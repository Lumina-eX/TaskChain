export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { withAuthCtx } from '@/lib/auth/middleware'
import { contractFileService } from '@/lib/contract-files'
import { activityService } from '@/lib/activity'
import { contractAuditLogService } from '@/lib/audit-log'

type RouteContext = { params: Promise<{ fileId: string }> }

// DELETE /api/files/:fileId - Delete a file (soft delete)
export const DELETE = withAuthCtx(
  async (request: NextRequest, auth, context: RouteContext) => {
    try {
      const params = await context.params
      const fileId = Number(params.fileId)

      if (!fileId || isNaN(fileId)) {
        return NextResponse.json(
          { error: 'Invalid file ID', code: 'INVALID_FILE_ID' },
          { status: 400 }
        )
      }

      // Get file metadata
      const fileMetadata = await contractFileService.getFileById(fileId)

      if (!fileMetadata) {
        return NextResponse.json(
          { error: 'File not found', code: 'FILE_NOT_FOUND' },
          { status: 404 }
        )
      }

      if (fileMetadata.is_deleted) {
        return NextResponse.json(
          { error: 'File already deleted', code: 'ALREADY_DELETED' },
          { status: 400 }
        )
      }

      // Check if user has access to the contract
      const access = await contractFileService.checkContractAccess(
        fileMetadata.contract_id,
        auth.walletAddress
      )

      if (!access.hasAccess) {
        return NextResponse.json(
          { error: 'Access denied', code: 'ACCESS_DENIED' },
          { status: 403 }
        )
      }

      // Check if user is authorized to delete
      // Only the uploader, contract participants, or admins can delete
      const isUploader = access.userId === fileMetadata.uploaded_by
      const isAdmin = access.userRole === 'admin'

      if (!isUploader && !isAdmin && !access.isParticipant) {
        return NextResponse.json(
          {
            error: 'Only the uploader or contract participants can delete files',
            code: 'INSUFFICIENT_PERMISSIONS',
          },
          { status: 403 }
        )
      }

      // Soft delete the file
      await contractFileService.deleteFile({
        fileId,
        deletedBy: access.userId,
        deletedByWallet: auth.walletAddress,
      })

      // Log activity (best effort)
      activityService
        .log({
          actorId: access.userId,
          contractId: fileMetadata.contract_id,
          milestoneId: fileMetadata.milestone_id,
          actionType: 'file_deleted',
          description: `File "${fileMetadata.original_filename}" deleted`,
          metadata: {
            file_id: fileId,
            filename: fileMetadata.original_filename,
            file_size: fileMetadata.file_size,
          },
        })
        .catch((err: unknown) =>
          console.error('[activity] Failed to log file_deleted:', err)
        )

      // Audit log (best effort)
      contractAuditLogService
        .createLog(
          {
            contractId: fileMetadata.contract_id,
            projectId: 0, // Will be fetched from contract
            action: 'contract_creation', // Using existing action type
            actorUserId: access.userId,
            actorWallet: auth.walletAddress,
            metadata: {
              action: 'file_delete',
              file_id: fileId,
              filename: fileMetadata.original_filename,
            },
          },
          auth.walletAddress
        )
        .catch((err: unknown) =>
          console.error('[audit] Failed to log file deletion:', err)
        )

      return NextResponse.json(
        {
          success: true,
          message: 'File deleted successfully',
          file_id: fileId,
        },
        { status: 200 }
      )
    } catch (error) {
      console.error('[DELETE /api/files/:fileId]', error)
      return NextResponse.json(
        {
          error: 'Failed to delete file',
          code: 'SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Unknown error',
        },
        { status: 500 }
      )
    }
  }
)

// GET /api/files/:fileId - Get file metadata, versions, download, or preview
export const GET = withAuthCtx(
  async (request: NextRequest, auth, context: RouteContext) => {
    try {
      const params = await context.params
      const fileId = Number(params.fileId)

      if (!fileId || isNaN(fileId)) {
        return NextResponse.json(
          { error: 'Invalid file ID', code: 'INVALID_FILE_ID' },
          { status: 400 }
        )
      }

      const url = new URL(request.url)
      const wantVersions = url.searchParams.get('versions') === 'true'
      const wantDownload = url.searchParams.get('download') === 'true'
      const wantPreview = url.searchParams.get('preview') === 'true'

      // Get file metadata
      const fileMetadata = await contractFileService.getFileById(fileId)

      if (!fileMetadata) {
        return NextResponse.json(
          { error: 'File not found', code: 'FILE_NOT_FOUND' },
          { status: 404 }
        )
      }

      // Check if user has access to the contract
      const access = await contractFileService.checkContractAccess(
        fileMetadata.contract_id,
        auth.walletAddress
      )

      if (!access.hasAccess) {
        return NextResponse.json(
          { error: 'Access denied', code: 'ACCESS_DENIED' },
          { status: 403 }
        )
      }

      // --- Version history mode ---
      if (wantVersions) {
        const versions = await contractFileService.listFileVersions(fileId)
        return NextResponse.json({ file_id: fileId, versions })
      }

      // For download/preview, refuse soft-deleted files with 410 Gone
      if ((wantDownload || wantPreview) && fileMetadata.is_deleted) {
        return NextResponse.json(
          { error: 'File has been deleted and is no longer available', code: 'GONE' },
          { status: 410 }
        )
      }

      // --- Download mode ---
      if (wantDownload) {
        const fileData = await contractFileService.getFileForDownload(fileId)
        if (!fileData) {
          return NextResponse.json(
            { error: 'File not available for download', code: 'FILE_NOT_FOUND' },
            { status: 404 }
          )
        }

        // Log the download (best effort)
        contractFileService
          .logDownload(
            fileId,
            access.userId,
            request.headers.get('x-forwarded-for') ?? request.headers.get('x-real-ip') ?? null,
            request.headers.get('user-agent') ?? null
          )
          .catch((err: unknown) => console.error('[download] Failed to log download:', err))

        return new Response(fileData.buffer, {
          status: 200,
          headers: {
            'Content-Type': fileData.mime_type,
            'Content-Disposition': `attachment; filename="${encodeURIComponent(fileData.filename)}"`,
            'Content-Length': String(fileData.file_size),
          },
        })
      }

      // --- Preview mode ---
      if (wantPreview) {
        const PREVIEWABLE = ['image/', 'application/pdf', 'text/plain']
        const isPreviewable = PREVIEWABLE.some((prefix) =>
          fileMetadata.mime_type.startsWith(prefix)
        )

        if (!isPreviewable) {
          return NextResponse.json(
            {
              error: 'Preview is not supported for this file type',
              code: 'UNSUPPORTED_PREVIEW_TYPE',
              mime_type: fileMetadata.mime_type,
            },
            { status: 415 }
          )
        }

        const fileData = await contractFileService.getFileForDownload(fileId)
        if (!fileData) {
          return NextResponse.json(
            { error: 'File not available', code: 'FILE_NOT_FOUND' },
            { status: 404 }
          )
        }

        return new Response(fileData.buffer, {
          status: 200,
          headers: {
            'Content-Type': fileData.mime_type,
            'Content-Disposition': `inline; filename="${encodeURIComponent(fileData.filename)}"`,
            'Content-Length': String(fileData.file_size),
          },
        })
      }

      // --- Default: return metadata ---
      // Surface soft-deleted files with their status (let the UI render "unavailable")
      if (fileMetadata.is_deleted) {
        return NextResponse.json(
          {
            error: 'File has been deleted',
            code: 'GONE',
            file: {
              id: fileMetadata.id,
              original_filename: fileMetadata.original_filename,
              mime_type: fileMetadata.mime_type,
              file_size: fileMetadata.file_size,
              is_deleted: true,
              deleted_at: fileMetadata.deleted_at,
            },
          },
          { status: 410 }
        )
      }

      return NextResponse.json({
        id: fileMetadata.id,
        contract_id: fileMetadata.contract_id,
        milestone_id: fileMetadata.milestone_id,
        original_filename: fileMetadata.original_filename,
        mime_type: fileMetadata.mime_type,
        file_size: fileMetadata.file_size,
        file_hash: fileMetadata.file_hash,
        version: fileMetadata.version,
        parent_file_id: fileMetadata.parent_file_id,
        is_latest_version: fileMetadata.is_latest_version,
        is_deleted: fileMetadata.is_deleted,
        deleted_at: fileMetadata.deleted_at,
        description: fileMetadata.description,
        tags: fileMetadata.tags,
        created_at: fileMetadata.created_at,
        updated_at: fileMetadata.updated_at,
        uploader: {
          id: fileMetadata.uploaded_by,
          username: fileMetadata.uploader_username,
          wallet_address: fileMetadata.uploader_wallet,
        },
      })
    } catch (error) {
      console.error('[GET /api/files/:fileId]', error)
      return NextResponse.json(
        {
          error: 'Failed to retrieve file',
          code: 'SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Unknown error',
        },
        { status: 500 }
      )
    }
  }
)
