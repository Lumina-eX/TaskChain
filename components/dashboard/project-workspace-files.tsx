'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  File as FileIcon,
  FileText,
  History,
  Image as ImageIcon,
  Lock,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

export interface ProjectWorkspaceFilesProps {
  /** Contract id used to fetch the project's shared files. */
  contractId: string;
  /** Optional project id, passed through to the files API for scoping. */
  projectId?: string;
  /** Optional callback invoked after a successful download. */
  onDownload?: (file: WorkspaceFile) => void;
  /** Optional className for the outer container. */
  className?: string;
}

export interface WorkspaceFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  version: number;
  isLatest?: boolean;
  milestoneId?: string | null;
  milestoneName?: string | null;
  uploadedBy?: string | null;
  uploaderWallet?: string | null;
  uploadedAt?: string | null;
  url?: string | null;
  status?: 'active' | 'deleted' | 'unavailable' | string;
  deletedAt?: string | null;
}

interface FileVersion {
  id: string;
  version: number;
  name?: string;
  mimeType?: string;
  size?: number;
  uploadedBy?: string | null;
  uploaderWallet?: string | null;
  uploadedAt?: string | null;
  url?: string | null;
  status?: 'active' | 'deleted' | 'unavailable' | string;
  deletedAt?: string | null;
  isLatest?: boolean;
}

type LoadState = 'loading' | 'ready' | 'error' | 'forbidden';

type ToastKind = 'success' | 'error' | 'info';

interface ToastMessage {
  id: number;
  kind: ToastKind;
  message: string;
}

const UNASSIGNED_KEY = '__unassigned__';
const UNASSIGNED_LABEL = 'Unassigned / General';

const PREVIEWABLE_MIME_PREFIXES = ['image/'];
const PREVIEWABLE_MIME_TYPES = [
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
];

function isPreviewable(mimeType?: string | null): boolean {
  if (!mimeType) return false;
  const normalized = mimeType.toLowerCase();
  if (PREVIEWABLE_MIME_TYPES.includes(normalized)) return true;
  return PREVIEWABLE_MIME_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function formatBytes(bytes?: number | null): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unitIndex]}`;
}

function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function shortenWallet(wallet?: string | null): string {
  if (!wallet) return '';
  if (wallet.length <= 12) return wallet;
  return `${wallet.slice(0, 6)}…${wallet.slice(-4)}`;
}

function uploaderLabel(file: {
  uploadedBy?: string | null;
  uploaderWallet?: string | null;
}): string {
  if (file.uploadedBy) return file.uploadedBy;
  if (file.uploaderWallet) return shortenWallet(file.uploaderWallet);
  return 'Unknown uploader';
}

function fileTypeLabel(mimeType?: string | null): string {
  if (!mimeType) return 'Unknown type';
  return mimeType;
}

function isUnavailable(file: { status?: string | null }): boolean {
  return file.status === 'deleted' || file.status === 'unavailable';
}

function fileIcon(mimeType?: string | null) {
  if (!mimeType) return FileIcon;
  const normalized = mimeType.toLowerCase();
  if (normalized.startsWith('image/')) return ImageIcon;
  if (
    normalized.startsWith('text/') ||
    normalized === 'application/pdf' ||
    normalized === 'application/json'
  ) {
    return FileText;
  }
  return FileIcon;
}

async function parseErrorBody(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (data && typeof data === 'object') {
      const message =
        (data as { error?: string; message?: string }).error ??
        (data as { error?: string; message?: string }).message;
      if (typeof message === 'string' && message.trim()) return message;
    }
  } catch {
    // ignore parse failures
  }
  return res.statusText || `Request failed with status ${res.status}`;
}

export default function ProjectWorkspaceFiles({
  contractId,
  projectId,
  onDownload,
  className,
}: ProjectWorkspaceFilesProps) {
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [activeMilestone, setActiveMilestone] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [previewFile, setPreviewFile] = useState<WorkspaceFile | null>(null);
  const [historyFile, setHistoryFile] = useState<WorkspaceFile | null>(null);
  const [versions, setVersions] = useState<FileVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState<boolean>(false);
  const [versionsError, setVersionsError] = useState<string>('');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastIdRef = useRef(0);

  const pushToast = useCallback((kind: ToastKind, message: string) => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, kind, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const fetchFiles = useCallback(async () => {
    if (!contractId) {
      setLoadState('error');
      setErrorMessage('No contract selected.');
      return;
    }
    setLoadState('loading');
    setErrorMessage('');
    try {
      const params = new URLSearchParams({ contractId });
      if (projectId) params.set('projectId', projectId);
      const res = await fetch(`/api/files?${params.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'include',
      });

      if (res.status === 403) {
        setFiles([]);
        setLoadState('forbidden');
        return;
      }
      if (!res.ok) {
        const message = await parseErrorBody(res);
        setErrorMessage(message);
        setLoadState('error');
        return;
      }

      const data = await res.json();
      const rawList: unknown = Array.isArray(data)
        ? data
        : data && typeof data === 'object' && Array.isArray((data as { files?: unknown }).files)
          ? (data as { files: unknown[] }).files
          : [];

      const normalized: WorkspaceFile[] = (rawList as Array<Record<string, unknown>>).map(
        (item) => ({
          id: String(item.id ?? item.fileId ?? ''),
          name: String(item.name ?? item.fileName ?? 'Untitled file'),
          mimeType: String(item.mimeType ?? item.type ?? 'application/octet-stream'),
          size: typeof item.size === 'number' ? item.size : Number(item.size ?? 0) || 0,
          version: typeof item.version === 'number' ? item.version : Number(item.version ?? 1) || 1,
          isLatest: item.isLatest === undefined ? true : Boolean(item.isLatest),
          milestoneId:
            item.milestoneId === null || item.milestoneId === undefined
              ? null
              : String(item.milestoneId),
          milestoneName:
            item.milestoneName === null || item.milestoneName === undefined
              ? null
              : String(item.milestoneName),
          uploadedBy:
            item.uploadedBy === null || item.uploadedBy === undefined
              ? null
              : String(item.uploadedBy),
          uploaderWallet:
            item.uploaderWallet === null || item.uploaderWallet === undefined
              ? null
              : String(item.uploaderWallet),
          uploadedAt:
            item.uploadedAt === null || item.uploadedAt === undefined
              ? null
              : String(item.uploadedAt),
          url: item.url === null || item.url === undefined ? null : String(item.url),
          status: item.status === undefined ? 'active' : String(item.status),
          deletedAt:
            item.deletedAt === null || item.deletedAt === undefined
              ? null
              : String(item.deletedAt),
        }),
      );

      setFiles(normalized);
      setLoadState('ready');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load files.');
      setLoadState('error');
    }
  }, [contractId, projectId]);

  useEffect(() => {
    void fetchFiles();
  }, [fetchFiles]);

  const milestoneGroups = useMemo(() => {
    const map = new Map<string, { key: string; label: string; files: WorkspaceFile[] }>();
    for (const file of files) {
      const key = file.milestoneId ? String(file.milestoneId) : UNASSIGNED_KEY;
      const label = file.milestoneId
        ? file.milestoneName || `Milestone ${file.milestoneId}`
        : UNASSIGNED_LABEL;
      if (!map.has(key)) {
        map.set(key, { key, label, files: [] });
      }
      map.get(key)!.files.push(file);
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.key === UNASSIGNED_KEY) return 1;
      if (b.key === UNASSIGNED_KEY) return -1;
      return a.label.localeCompare(b.label);
    });
  }, [files]);

  const filteredGroups = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return milestoneGroups
      .filter((group) => activeMilestone === 'all' || group.key === activeMilestone)
      .map((group) => ({
        ...group,
        files: group.files.filter((file) => {
          if (!query) return true;
          return (
            file.name.toLowerCase().includes(query) ||
            file.mimeType.toLowerCase().includes(query) ||
            uploaderLabel(file).toLowerCase().includes(query)
          );
        }),
      }))
      .filter((group) => group.files.length > 0);
  }, [milestoneGroups, activeMilestone, searchQuery]);

  const totalVisible = useMemo(
    () => filteredGroups.reduce((sum, group) => sum + group.files.length, 0),
    [filteredGroups],
  );

  const openPreview = useCallback((file: WorkspaceFile) => {
    if (isUnavailable(file)) {
      pushToast('error', 'This file is no longer available.');
      return;
    }
    setPreviewFile(file);
  }, [pushToast]);

  const handleDownload = useCallback(
    async (file: WorkspaceFile) => {
      if (isUnavailable(file)) {
        pushToast('error', 'This file is no longer available for download.');
        return;
      }
      setDownloadingId(file.id);
      try {
        const params = new URLSearchParams({ contractId, fileId: file.id });
        const res = await fetch(`/api/files/${encodeURIComponent(file.id)}/download?${params.toString()}`, {
          method: 'GET',
          credentials: 'include',
        });

        if (res.status === 403) {
          pushToast('error', 'You do not have permission to download this file.');
          return;
        }
        if (res.status === 410) {
          setFiles((prev) =>
            prev.map((f) => (f.id === file.id ? { ...f, status: 'unavailable' } : f)),
          );
          pushToast('error', 'This file is no longer available.');
          return;
        }
        if (!res.ok) {
          const message = await parseErrorBody(res);
          pushToast('error', message || 'Download failed.');
          return;
        }

        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = file.name || 'download';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);

        pushToast('success', `Downloaded ${file.name}`);
        onDownload?.(file);
      } catch (err) {
        pushToast('error', err instanceof Error ? err.message : 'Download failed.');
      } finally {
        setDownloadingId(null);
      }
    },
    [contractId, onDownload, pushToast],
  );

  const openHistory = useCallback(
    async (file: WorkspaceFile) => {
      setHistoryFile(file);
      setVersions([]);
      setVersionsError('');
      setVersionsLoading(true);
      try {
        const params = new URLSearchParams({ contractId, fileId: file.id });
        const res = await fetch(`/api/files/${encodeURIComponent(file.id)}/versions?${params.toString()}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          credentials: 'include',
        });

        if (res.status === 403) {
          setVersionsError('You do not have permission to view this file’s history.');
          return;
        }
        if (res.status === 410) {
          setVersionsError('This file is no longer available.');
          return;
        }
        if (!res.ok) {
          setVersionsError(await parseErrorBody(res));
          return;
        }

        const data = await res.json();
        const rawList: unknown = Array.isArray(data)
          ? data
          : data && typeof data === 'object' && Array.isArray((data as { versions?: unknown }).versions)
            ? (data as { versions: unknown[] }).versions
            : [];

        const normalized: FileVersion[] = (rawList as Array<Record<string, unknown>>).map(
          (item) => ({
            id: String(item.id ?? item.fileId ?? ''),
            version: typeof item.version === 'number' ? item.version : Number(item.version ?? 1) || 1,
            name: item.name === undefined ? undefined : String(item.name),
            mimeType: item.mimeType === undefined ? undefined : String(item.mimeType),
            size: typeof item.size === 'number' ? item.size : item.size === undefined ? undefined : Number(item.size) || 0,
            uploadedBy:
              item.uploadedBy === null || item.uploadedBy === undefined
                ? null
                : String(item.uploadedBy),
            uploaderWallet:
              item.uploaderWallet === null || item.uploaderWallet === undefined
                ? null
                : String(item.uploaderWallet),
            uploadedAt:
              item.uploadedAt === null || item.uploadedAt === undefined
                ? null
                : String(item.uploadedAt),
            url: item.url === null || item.url === undefined ? null : String(item.url),
            status: item.status === undefined ? 'active' : String(item.status),
            deletedAt:
              item.deletedAt === null || item.deletedAt === undefined
                ? null
                : String(item.deletedAt),
            isLatest: item.isLatest === undefined ? undefined : Boolean(item.isLatest),
          }),
        );

        normalized.sort((a, b) => b.version - a.version);
        setVersions(normalized);
      } catch (err) {
        setVersionsError(err instanceof Error ? err.message : 'Failed to load version history.');
      } finally {
        setVersionsLoading(false);
      }
    },
    [contractId],
  );

  const latestVersionNumber = useMemo(() => {
    if (versions.length === 0) return historyFile?.version ?? 0;
    return Math.max(...versions.map((v) => v.version));
  }, [versions, historyFile]);

  const renderMetadata = (file: WorkspaceFile) => (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1">
        <Upload className="h-3 w-3" aria-hidden="true" />
        {uploaderLabel(file)}
      </span>
      <span className="inline-flex items-center gap-1">
        <Clock className="h-3 w-3" aria-hidden="true" />
        {formatDateTime(file.uploadedAt)}
      </span>
      <span>{formatBytes(file.size)}</span>
      <span className="font-mono">{fileTypeLabel(file.mimeType)}</span>
    </div>
  );

  const renderFileRow = (file: WorkspaceFile) => {
    const Icon = fileIcon(file.mimeType);
    const unavailable = isUnavailable(file);
    const previewable = isPreviewable(file.mimeType);
    const isDownloading = downloadingId === file.id;

    return (
      <div
        key={file.id}
        className={`flex flex-col gap-3 rounded-lg border p-3 transition-colors sm:flex-row sm:items-center sm:justify-between ${
          unavailable ? 'border-dashed bg-muted/40 opacity-80' : 'bg-card hover:bg-muted/30'
        }`}
      >
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted">
            {unavailable ? (
              <Trash2 className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            ) : (
              <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`truncate text-sm font-medium ${
                  unavailable ? 'line-through text-muted-foreground' : ''
                }`}
                title={file.name}
              >
                {file.name}
              </span>
              <Badge variant="secondary" className="shrink-0">
                v{file.version}
              </Badge>
              {file.isLatest !== false && !unavailable && (
                <Badge variant="default" className="shrink-0">
                  Latest
                </Badge>
              )}
              {unavailable && (
                <Badge variant="destructive" className="shrink-0">
                  {file.status === 'deleted' ? 'Deleted' : 'Unavailable'}
                </Badge>
              )}
            </div>
            <div className="mt-1">{renderMetadata(file)}</div>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openPreview(file)}
            disabled={unavailable}
            aria-label={`Preview ${file.name}`}
          >
            <Eye className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            Preview
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleDownload(file)}
            disabled={unavailable || isDownloading}
            aria-label={`Download ${file.name}`}
          >
            <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            {isDownloading ? 'Downloading…' : 'Download'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void openHistory(file)}
            aria-label={`Version history for ${file.name}`}
          >
            <History className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            Versions
          </Button>
        </div>
      </div>
    );
  };

  const renderLoading = () => (
    <div className="space-y-3" aria-busy="true" aria-live="polite">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center justify-between rounded-lg border p-3">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 animate-pulse rounded-md bg-muted" />
            <div className="space-y-2">
              <div className="h-3.5 w-40 animate-pulse rounded bg-muted" />
              <div className="h-3 w-64 animate-pulse rounded bg-muted" />
            </div>
          </div>
          <div className="hidden gap-2 sm:flex">
            <div className="h-8 w-20 animate-pulse rounded bg-muted" />
            <div className="h-8 w-24 animate-pulse rounded bg-muted" />
          </div>
        </div>
      ))}
    </div>
  );

  const renderForbidden = () => (
    <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-10 text-center">
      <Lock className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
      <div>
        <p className="text-sm font-medium">Access restricted</p>
        <p className="mt-1 text-sm text-muted-foreground">
          You do not have permission to view files for this project. Only authorized contract
          participants can access shared files.
        </p>
      </div>
    </div>
  );

  const renderError = () => (
    <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-10 text-center">
      <AlertTriangle className="h-8 w-8 text-destructive" aria-hidden="true" />
      <div>
        <p className="text-sm font-medium">Unable to load files</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {errorMessage || 'Something went wrong while fetching the project files.'}
        </p>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => void fetchFiles()}>
        <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        Try again
      </Button>
    </div>
  );

  const renderEmpty = () => (
    <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-10 text-center">
      <FileIcon className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
      <div>
        <p className="text-sm font-medium">
          {files.length === 0 ? 'No files yet' : 'No matching files'}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {files.length === 0
            ? 'Shared documents and deliverables will appear here once they are uploaded.'
            : 'Try adjusting your search or milestone filter.'}
        </p>
      </div>
      {files.length > 0 && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setSearchQuery('');
            setActiveMilestone('all');
          }}
        >
          Clear filters
        </Button>
      )}
    </div>
  );

  const renderPreviewModal = () => {
    if (!previewFile) return null;
    const previewable = isPreviewable(previewFile.mimeType);
    const src = previewFile.url || '';
    const isImage = previewFile.mimeType.toLowerCase().startsWith('image/');

    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        role="dialog"
        aria-modal="true"
        aria-label={`Preview of ${previewFile.name}`}
        onClick={() => setPreviewFile(null)}
      >
        <div
          className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-background shadow-xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b px-4 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{previewFile.name}</p>
              <p className="text-xs text-muted-foreground">
                {formatBytes(previewFile.size)} · {fileTypeLabel(previewFile.mimeType)} · v
                {previewFile.version}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setPreviewFile(null)}
              aria-label="Close preview"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
          <div className="flex-1 overflow-auto bg-muted/30 p-4">
            {!previewable ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <FileIcon className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm font-medium">Preview not supported</p>
                <p className="text-sm text-muted-foreground">
                  {fileTypeLabel(previewFile.mimeType)} files cannot be previewed in the browser.
                  Download the file to view it.
                </p>
              </div>
            ) : !src ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <AlertTriangle className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm text-muted-foreground">
                  Preview is unavailable for this file. Try downloading it instead.
                </p>
              </div>
            ) : isImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={src}
                alt={previewFile.name}
                className="mx-auto max-h-[70vh] max-w-full rounded object-contain"
              />
            ) : (
              <iframe
                src={src}
                title={previewFile.name}
                className="h-[70vh] w-full rounded border bg-background"
              />
            )}
          </div>
          <div className="flex items-center justify-end gap-2 border-t px-4 py-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleDownload(previewFile)}
              disabled={downloadingId === previewFile.id}
            >
              <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {downloadingId === previewFile.id ? 'Downloading…' : 'Download'}
            </Button>
          </div>
        </div>
      </div>
    );
  };

  const renderHistoryDrawer = () => {
    if (!historyFile) return null;
    return (
      <div
        className="fixed inset-0 z-50 flex justify-end bg-black/60"
        role="dialog"
        aria-modal="true"
        aria-label={`Version history for ${historyFile.name}`}
        onClick={() => setHistoryFile(null)}
      >
        <div
          className="flex h-full w-full max-w-md flex-col overflow-hidden bg-background shadow-xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b px-4 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">Version history</p>
              <p className="truncate text-xs text-muted-foreground">{historyFile.name}</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setHistoryFile(null)}
              aria-label="Close version history"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>

          <div className="flex-1 overflow-auto p-4">
            {versionsLoading ? (
              <div className="space-y-3" aria-busy="true">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="space-y-2 rounded-lg border p-3">
                    <div className="h-3.5 w-24 animate-pulse rounded bg-muted" />
                    <div className="h-3 w-48 animate-pulse rounded bg-muted" />
                  </div>
                ))}
              </div>
            ) : versionsError ? (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-6 text-center">
                <AlertTriangle className="h-6 w-6 text-destructive" aria-hidden="true" />
                <p className="text-sm text-muted-foreground">{versionsError}</p>
              </div>
            ) : versions.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-6 text-center">
                <History className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm text-muted-foreground">
                  No version history is available for this file.
                </p>
              </div>
            ) : (
              <ol className="space-y-3">
                {versions.map((version) => {
                  const isLatest = version.version === latestVersionNumber;
                  const unavailable = isUnavailable(version);
                  return (
                    <li
                      key={`${version.id}-${version.version}`}
                      className={`rounded-lg border p-3 ${
                        unavailable ? 'border-dashed bg-muted/40 opacity-80' : 'bg-card'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium">v{version.version}</span>
                          {isLatest ? (
                            <Badge variant="default">Latest</Badge>
                          ) : (
                            <Badge variant="outline">Historical</Badge>
                          )}
                          {unavailable && (
                            <Badge variant="destructive">
                              {version.status === 'deleted' ? 'Deleted' : 'Unavailable'}
                            </Badge>
                          )}
                        </div>
                        {!unavailable && version.url && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            asChild
                          >
                            <a
                              href={version.url}
                              download={version.name || historyFile.name}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                              Download
                            </a>
                          </Button>
                        )}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <Upload className="h-3 w-3" aria-hidden="true" />
                          {uploaderLabel(version)}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          {formatDateTime(version.uploadedAt)}
                        </span>
                        {version.size !== undefined && <span>{formatBytes(version.size)}</span>}
                        {version.mimeType && (
                          <span className="font-mono">{fileTypeLabel(version.mimeType)}</span>
                        )}
                      </div>
                      {unavailable && version.deletedAt && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Removed {formatDateTime(version.deletedAt)}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className={className}>
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText className="h-4 w-4" aria-hidden="true" />
              Shared Files
            </CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              Project documents, deliverables, and milestone resources.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void fetchFiles()}
            disabled={loadState === 'loading'}
          >
            <RefreshCw
              className={`mr-1.5 h-3.5 w-3.5 ${loadState === 'loading' ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Refresh
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          {loadState === 'ready' && files.length > 0 && (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative w-full sm:max-w-xs">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search files…"
                  aria-label="Search files"
                  className="h-9 w-full rounded-md border bg-background pl-8 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
              <Tabs
                value={activeMilestone}
                onValueChange={setActiveMilestone}
                className="w-full sm:w-auto"
              >
                <TabsList className="flex w-full flex-wrap justify-start gap-1 sm:w-auto">
                  <TabsTrigger value="all">All</TabsTrigger>
                  {milestoneGroups.map((group) => (
                    <TabsTrigger key={group.key} value={group.key}>
                      {group.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>
          )}

          {loadState === 'loading' && renderLoading()}