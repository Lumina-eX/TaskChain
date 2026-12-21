export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { withAuthCtx } from '@/lib/auth/middleware'
import { contractFileService } from '@/lib/contract-files'
import { activityService } from '@/lib/activity'
import { contractAuditLogService } from '@/lib/audit-log'

type RouteContext = { params: Promise<{ fileId: string }> }

const PREVIEWABLE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'application/pdf',
  'text/plain',
])

function isPreviewableMimeType(mimeType: string | null | undefined): boolean {
  if (!mimeType) return false
  return PREVIEWABLE_MIME_TYPES.has(mimeType.toLowerCase())
}

function sanitizeFilenameForHeader(filename: string): string {
  return filename.replace(/[\r\n"]/g, '_')
}

function buildContentDisposition(
  disposition: 'inline' | 'attachment',
  filename: string
): string {
  const safe = sanitizeFilenameForHeader(filename)
  return `${disposition}; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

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

// GET /api/files/:fileId - Get file metadata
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

      const searchParams = request.nextUrl.searchParams
      const wantsVersions = searchParams.get('versions') === 'true'
      const wantsDownload = searchParams.get('download') === 'true'
      const wantsPreview = searchParams.get('preview') === 'true'

      // Version history mode: return the full lineage, including soft-deleted entries
      if (wantsVersions) {
        const versions = await contractFileService.getFileVersions(fileId)

        const formattedVersions = versions.map((version) => ({
          id: version.id,
          contract_id: version.contract_id,
          milestone_id: version.milestone_id,
          original_filename: version.original_filename,
          mime_type: version.mime_type,
          file_size: version.file_size,
          file_hash: version.file_hash,
          version: version.version,
          parent_file_id: version.parent_file_id,
          is_latest_version: version.is_latest_version,
          is_deleted: version.is_deleted,
          deleted_at: version.deleted_at,
          description: version.description,
          tags: version.tags,
          created_at: version.created_at,
          updated_at: version.updated_at,
          uploader: {
            id: version.uploaded_by,
            username: version.uploader_username,
            wallet_address: version.uploader_wallet,
          },
        }))

        return NextResponse.json({
          file_id: fileId,
          contract_id: fileMetadata.contract_id,
          milestone_id: fileMetadata.milestone_id,
          total_versions: formattedVersions.length,
          versions: formattedVersions,
        })
      }

      // Download and preview modes require the file to be available
      if (wantsDownload || wantsPreview) {
        if (fileMetadata.is_deleted) {
          return NextResponse.json(
            {
              error: 'File is no longer available',
              code: 'FILE_GONE',
            },
            { status: 410 }
          )
        }

        if (wantsPreview && !isPreviewableMimeType(fileMetadata.mime_type)) {
          return NextResponse.json(
            {
              error: 'File type cannot be previewed',
              code: 'PREVIEW_UNSUPPORTED',
              mime_type: fileMetadata.mime_type,
            },
            { status: 415 }
          )
        }

        const fileContent = await contractFileService.getFileContent(fileId)

        if (!fileContent) {
          return NextResponse.json(
            {
              error: 'File content is unavailable',
              code: 'FILE_CONTENT_UNAVAILABLE',
            },
            { status: 410 }
          )
        }

        if (wantsDownload) {
          // Log the download (best effort)
          contractFileService
            .logDownload({
              fileId,
              downloadedBy: access.userId,
              downloadedByWallet: auth.walletAddress,
            })
            .catch((err: unknown) =>
              console.error('[files] Failed to log download:', err)
            )
        }

        const headers = new Headers()
        headers.set(
          'Content-Type',
          fileMetadata.mime_type || 'application/octet-stream'
        )
        headers.set('Content-Length', String(fileContent.byteLength))
        headers.set(
          'Content-Disposition',
          buildContentDisposition(
            wantsDownload ? 'attachment' : 'inline',
            fileMetadata.original_filename
          )
        )
        headers.set('Cache-Control', 'private, no-store')
        headers.set('X-Content-Type-Options', 'nosniff')

        return new NextResponse(fileContent, { status: 200, headers })
      }

      // Soft-deleted files are reported with a distinct status so the UI can
      // render the unavailable state instead of a generic error.
      if (fileMetadata.is_deleted) {
        return NextResponse.json(
          {
            error: 'File is no longer available',
            code: 'FILE_GONE',
            file_id: fileMetadata.id,
            deleted_at: fileMetadata.deleted_at,
          },
          { status: 410 }
        )
      }

      // Return file metadata (excluding sensitive fields)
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
          error: 'Failed to retrieve file metadata',
          code: 'SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Unknown error',
        },
        { status: 500 }
      )
    }
  }
)

// GET /api/files?contractId=...&milestoneId=... - List files for a contract
export const listFilesHandler = withAuthCtx(
  async (request: NextRequest, auth) => {
    try {
      const searchParams = request.nextUrl.searchParams
      const contractId = Number(searchParams.get('contractId'))
      const milestoneIdParam = searchParams.get('milestoneId')
      const includeDeleted = searchParams.get('includeDeleted') === 'true'

      if (!contractId || isNaN(contractId)) {
        return NextResponse.json(
          { error: 'Invalid contract ID', code: 'INVALID_CONTRACT_ID' },
          { status: 400 }
        )
      }

      let milestoneId: number | undefined
      if (milestoneIdParam !== null && milestoneIdParam !== '') {
        milestoneId = Number(milestoneIdParam)
        if (isNaN(milestoneId)) {
          return NextResponse.json(
            { error: 'Invalid milestone ID', code: 'INVALID_MILESTONE_ID' },
            { status: 400 }
          )
        }
      }

      // Enforce participant-only access
      const access = await contractFileService.checkContractAccess(
        contractId,
        auth.walletAddress
      )

      if (!access.hasAccess) {
        return NextResponse.json(
          { error: 'Access denied', code: 'ACCESS_DENIED' },
          { status: 403 }
        )
      }

      const files = await contractFileService.listFiles({
        contractId,
        milestoneId,
        includeDeleted,
      })

      const formattedFiles = files.map((file) => ({
        id: file.id,
        contract_id: file.contract_id,
        milestone_id: file.milestone_id,
        milestone: file.milestone_id
          ? {
              id: file.milestone_id,
              title: file.milestone_title ?? null,
              status: file.milestone_status ?? null,
            }
          : null,
        original_filename: file.original_filename,
        mime_type: file.mime_type,
        file_size: file.file_size,
        file_hash: file.file_hash,
        version: file.version,
        parent_file_id: file.parent_file_id,
        is_latest_version: file.is_latest_version,
        is_deleted: file.is_deleted,
        deleted_at: file.deleted_at,
        description: file.description,
        tags: file.tags,
        created_at: file.created_at,
        updated_at: file.updated_at,
        uploader: {
          id: file.uploaded_by,
          username: file.uploader_username,
          wallet_address: file.uploader_wallet,
        },
      }))

      return NextResponse.json({
        contract_id: contractId,
        milestone_id: milestoneId ?? null,
        total: formattedFiles.length,
        files: formattedFiles,
      })
    } catch (error) {
      console.error('[GET /api/files]', error)
      return NextResponse.json(
        {
          error: 'Failed to list files',
          code: 'SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Unknown error',
        },
        { status: 500 }
      )
    }
  }
)
