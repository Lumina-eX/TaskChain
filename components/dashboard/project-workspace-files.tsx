"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Eye,
  FileText,
  Filter,
  History,
  Loader2,
  Search,
  ShieldOff,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  ContractFileVersion,
  ContractFileWithMilestone,
  FileVersionHistoryResponse,
} from "@/lib/contract-files";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ProjectWorkspaceFilesProps {
  /** UUID of the project (used to resolve the integer contract_id). */
  projectId: string;
  milestones?: { id: string; title: string; status: string }[];
  className?: string;
}

interface FilesApiResponse {
  files: ContractFileWithMilestone[];
  pagination: {
    limit: number;
    offset: number;
    total: number;
    hasMore: boolean;
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getAuthHeaders(): Record<string, string> {
  const token =
    typeof window !== "undefined"
      ? localStorage.getItem("tc_dev_access_token")
      : null;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function mimeLabel(mime: string): string {
  const map: Record<string, string> = {
    "application/pdf": "PDF",
    "text/plain": "Text",
    "image/png": "PNG",
    "image/jpeg": "JPEG",
    "image/gif": "GIF",
    "image/webp": "WebP",
    "application/zip": "ZIP",
    "application/json": "JSON",
  };
  return map[mime] ?? mime.split("/")[1]?.toUpperCase() ?? mime;
}

const PREVIEWABLE_PREFIXES = ["image/", "application/pdf", "text/plain"];
function isPreviewable(mime: string) {
  return PREVIEWABLE_PREFIXES.some((p) => mime.startsWith(p));
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function FileSkeleton() {
  return (
    <div className="flex items-center gap-4 p-4 rounded-lg border border-border/40 bg-card/50">
      <Skeleton className="h-8 w-8 rounded" />
      <div className="flex-1 space-y-2">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-3 w-32" />
      </div>
      <Skeleton className="h-6 w-16 rounded" />
      <Skeleton className="h-8 w-24 rounded" />
    </div>
  );
}

interface VersionHistoryDrawerProps {
  fileId: number | null;
  filename: string;
  open: boolean;
  onClose: () => void;
}

function VersionHistoryDrawer({
  fileId,
  filename,
  open,
  onClose,
}: VersionHistoryDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<FileVersionHistoryResponse | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || fileId === null) return;

    const controller = new AbortController();

    async function fetchHistory() {
      setLoading(true);
      setError(null);
      try {
        const r = await fetch(`/api/files/${fileId}?versions=true`, {
          headers: getAuthHeaders(),
          credentials: "include",
          signal: controller.signal,
        });
        const data: FileVersionHistoryResponse = await r.json();
        setHistory(data);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        setError("Failed to load version history.");
      } finally {
        setLoading(false);
      }
    }

    fetchHistory();

    return () => controller.abort();
  }, [open, fileId]);

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="h-4 w-4" />
            Version History
          </DialogTitle>
          <p className="text-sm text-muted-foreground truncate">{filename}</p>
        </DialogHeader>

        {loading && (
          <div className="flex items-center justify-center py-8 text-muted-foreground gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading…
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 text-destructive text-sm py-4">
            <AlertCircle className="h-4 w-4" />
            {error}
          </div>
        )}

        {!loading && !error && history && (
          <ScrollArea className="max-h-[60vh]">
            <div className="space-y-2 pr-2">
              {history.versions.length === 0 && (
                <p className="text-sm text-muted-foreground text-center py-6">
                  No version history found.
                </p>
              )}
              {history.versions.map((v: ContractFileVersion) => (
                <div
                  key={v.id}
                  className={`flex items-start gap-3 p-3 rounded-lg border ${
                    v.is_deleted
                      ? "border-destructive/20 bg-destructive/5 opacity-70"
                      : v.is_latest_version
                      ? "border-secondary/40 bg-secondary/5"
                      : "border-border/40 bg-card/50"
                  }`}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm">
                        v{v.version}
                      </span>
                      {v.is_latest_version && (
                        <Badge className="text-[10px] bg-secondary/20 text-secondary border-secondary/30">
                          Latest
                        </Badge>
                      )}
                      {v.is_deleted && (
                        <Badge
                          variant="destructive"
                          className="text-[10px] opacity-80"
                        >
                          Deleted
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {formatDate(v.created_at)}
                    </p>
                    {v.uploader_username && (
                      <p className="text-xs text-muted-foreground">
                        @{v.uploader_username}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-xs text-muted-foreground">
                      {formatFileSize(v.file_size)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {mimeLabel(v.mime_type)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </ScrollArea>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface PreviewModalProps {
  fileId: number | null;
  filename: string;
  mime: string;
  open: boolean;
  onClose: () => void;
}

function PreviewModal({
  fileId,
  filename,
  mime,
  open,
  onClose,
}: PreviewModalProps) {
  const previewable = isPreviewable(mime);
  const previewUrl =
    fileId !== null ? `/api/files/${fileId}?preview=true` : null;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 truncate">
            <Eye className="h-4 w-4 shrink-0" />
            <span className="truncate">{filename}</span>
          </DialogTitle>
        </DialogHeader>

        {!previewable ? (
          <div className="flex flex-col items-center justify-center py-12 text-center gap-3">
            <FileText className="h-10 w-10 text-muted-foreground/40" />
            <p className="font-semibold">Preview not available</p>
            <p className="text-sm text-muted-foreground">
              {mimeLabel(mime)} files cannot be previewed in the browser.
            </p>
          </div>
        ) : (
          <div className="flex-1 overflow-hidden rounded-md bg-muted/20 min-h-[300px]">
            {mime.startsWith("image/") && previewUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt={filename}
                className="max-w-full max-h-[70vh] object-contain mx-auto block"
              />
            )}
            {mime === "application/pdf" && previewUrl && (
              <iframe
                src={previewUrl}
                title={filename}
                className="w-full h-[70vh] border-0"
              />
            )}
            {mime === "text/plain" && previewUrl && (
              <iframe
                src={previewUrl}
                title={filename}
                className="w-full h-[70vh] border-0 font-mono text-sm"
              />
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface FileRowProps {
  file: ContractFileWithMilestone;
  onPreview: (file: ContractFileWithMilestone) => void;
  onVersionHistory: (file: ContractFileWithMilestone) => void;
}

function FileRow({ file, onPreview, onVersionHistory }: FileRowProps) {
  const [downloading, setDownloading] = useState(false);
  const deleted = file.is_deleted;

  async function handleDownload() {
    setDownloading(true);
    try {
      const res = await fetch(`/api/files/${file.id}?download=true`, {
        headers: getAuthHeaders(),
        credentials: "include",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.original_filename;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Downloaded "${file.original_filename}"`);
    } catch (err) {
      toast.error(
        `Download failed: ${err instanceof Error ? err.message : "Unknown error"}`
      );
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div
      className={`flex flex-col sm:flex-row sm:items-center gap-3 p-4 rounded-lg border transition-colors ${
        deleted
          ? "border-destructive/20 bg-destructive/5 opacity-70"
          : "border-border/40 bg-card/50 hover:border-border/70"
      }`}
    >
      {/* Icon + name */}
      <div className="flex items-start gap-3 flex-1 min-w-0">
        <FileText
          className={`h-8 w-8 shrink-0 mt-0.5 ${
            deleted ? "text-destructive/50" : "text-muted-foreground/60"
          }`}
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`font-medium text-sm truncate ${
                deleted ? "line-through text-muted-foreground" : ""
              }`}
            >
              {file.original_filename}
            </span>
            {deleted && (
              <Badge
                variant="destructive"
                className="text-[10px] shrink-0 opacity-80"
              >
                Unavailable
              </Badge>
            )}
            <Badge variant="outline" className="text-[10px] shrink-0">
              v{file.version}
            </Badge>
            {file.has_previous_versions && (
              <Badge
                variant="outline"
                className="text-[10px] shrink-0 text-muted-foreground"
              >
                Has history
              </Badge>
            )}
          </div>

          {/* Metadata row */}
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1">
            <span className="text-xs text-muted-foreground">
              {mimeLabel(file.mime_type)} · {formatFileSize(file.file_size)}
            </span>
            {file.uploader_username && (
              <span className="text-xs text-muted-foreground">
                @{file.uploader_username}
              </span>
            )}
            {file.uploader_wallet && !file.uploader_username && (
              <span className="text-xs text-muted-foreground font-mono truncate max-w-[140px]">
                {file.uploader_wallet}
              </span>
            )}
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Clock className="h-3 w-3" />
              {formatDate(file.created_at)}
            </span>
          </div>
        </div>
      </div>

      {/* Actions */}
      {!deleted && (
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <Button
            variant="outline"
            size="sm"
            className="text-xs h-7 px-2"
            onClick={() => onPreview(file)}
          >
            <Eye className="h-3 w-3 mr-1" />
            Preview
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-xs h-7 px-2"
            disabled={downloading}
            onClick={handleDownload}
          >
            {downloading ? (
              <Loader2 className="h-3 w-3 mr-1 animate-spin" />
            ) : (
              <Download className="h-3 w-3 mr-1" />
            )}
            Download
          </Button>
          {file.has_previous_versions && (
            <Button
              variant="ghost"
              size="sm"
              className="text-xs h-7 px-2 text-muted-foreground"
              onClick={() => onVersionHistory(file)}
            >
              <History className="h-3 w-3 mr-1" />
              History
            </Button>
          )}
        </div>
      )}
      {deleted && (
        <div className="shrink-0">
          <Button
            variant="ghost"
            size="sm"
            className="text-xs h-7 px-2 text-muted-foreground"
            onClick={() => onVersionHistory(file)}
          >
            <History className="h-3 w-3 mr-1" />
            History
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function ProjectWorkspaceFiles({
  projectId,
  milestones = [],
  className = "",
}: ProjectWorkspaceFilesProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [files, setFiles] = useState<ContractFileWithMilestone[]>([]);
  const [contractId, setContractId] = useState<number | null>(null);

  // Filter state
  const [search, setSearch] = useState("");
  const [selectedMilestone, setSelectedMilestone] = useState<string>("all");
  const [showFilterPanel, setShowFilterPanel] = useState(false);

  // Modal / drawer state
  const [previewFile, setPreviewFile] =
    useState<ContractFileWithMilestone | null>(null);
  const [versionFile, setVersionFile] =
    useState<ContractFileWithMilestone | null>(null);

  // Fetch files via the files list API (which accepts contractId)
  const loadFiles = useCallback(async (cid: number) => {
    try {
      const res = await fetch(
        `/api/files?contractId=${cid}&includeDeleted=true`,
        { headers: getAuthHeaders(), credentials: "include" }
      );

      if (res.status === 403) {
        setPermissionDenied(true);
        return;
      }

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Failed to load files.");
        return;
      }

      const data: FilesApiResponse = await res.json();
      setFiles(data.files ?? []);
    } catch {
      setError("Failed to load project files.");
    }
  }, []);

  // Resolve contract_id from project_id via the contracts API
  useEffect(() => {
    if (!projectId) return;
    setLoading(true);
    setError(null);
    setPermissionDenied(false);

    (async () => {
      try {
        // The projects API exposes milestones + project data; the contracts are
        // linked by project_id. We ask the server to resolve this.
        const res = await fetch(`/api/projects/${projectId}/contract-id`, {
          headers: getAuthHeaders(),
          credentials: "include",
        });

        if (res.status === 403) {
          setPermissionDenied(true);
          return;
        }

        if (!res.ok) {
          // Fall back: try to get contract_id from the existing contracts API
          const contractsRes = await fetch(
            `/api/contracts?projectId=${projectId}`,
            { headers: getAuthHeaders(), credentials: "include" }
          );
          if (contractsRes.ok) {
            const cdata = await contractsRes.json();
            const cid =
              cdata.contract_id ?? cdata.id ?? cdata.contracts?.[0]?.id ?? null;
            if (cid) {
              setContractId(Number(cid));
              await loadFiles(Number(cid));
              return;
            }
          }
          // Could not resolve — show empty state rather than error
          setFiles([]);
          return;
        }

        const data = await res.json();
        const cid = data.contract_id ?? data.id;
        if (!cid) {
          setFiles([]);
          return;
        }
        setContractId(Number(cid));
        await loadFiles(Number(cid));
      } catch {
        setError("Failed to load workspace files.");
      } finally {
        setLoading(false);
      }
    })();
  }, [projectId, loadFiles]);

  // Filtered & searched file list
  const filteredFiles = files.filter((f) => {
    const matchSearch =
      !search ||
      f.original_filename.toLowerCase().includes(search.toLowerCase()) ||
      (f.uploader_username ?? "")
        .toLowerCase()
        .includes(search.toLowerCase());
    const matchMilestone =
      selectedMilestone === "all" ||
      (selectedMilestone === "unassigned"
        ? f.milestone_id === null
        : String(f.milestone_id) === selectedMilestone);
    return matchSearch && matchMilestone;
  });

  // Group by milestone
  type Group = {
    milestoneId: number | null;
    title: string;
    status: string | null;
    sortOrder: number;
    files: ContractFileWithMilestone[];
  };

  const groups: Group[] = [];
  const seen = new Set<string>();

  for (const f of filteredFiles) {
    const key = f.milestone_id === null ? "null" : String(f.milestone_id);
    if (!seen.has(key)) {
      seen.add(key);
      groups.push({
        milestoneId: f.milestone_id,
        title:
          f.milestone_id === null
            ? "Unassigned / General"
            : (f.milestone_title ?? `Milestone ${f.milestone_id}`),
        status: f.milestone_status,
        sortOrder: f.milestone_sort_order ?? 999,
        files: [],
      });
    }
    const g = groups.find((g) => g.milestoneId === f.milestone_id)!;
    g.files.push(f);
  }
  groups.sort((a, b) => a.sortOrder - b.sortOrder);

  // Build milestone filter options from actual files
  const milestoneOptions = Array.from(
    new Map(
      files
        .filter((f) => f.milestone_id !== null)
        .map((f) => [
          String(f.milestone_id),
          f.milestone_title ?? `Milestone ${f.milestone_id}`,
        ])
    ).entries()
  );

  // --- Render states ---

  if (loading) {
    return (
      <div className={`space-y-3 ${className}`}>
        {[1, 2, 3].map((i) => (
          <FileSkeleton key={i} />
        ))}
      </div>
    );
  }

  if (permissionDenied) {
    return (
      <div
        className={`flex flex-col items-center justify-center py-16 gap-4 text-center ${className}`}
      >
        <ShieldOff className="h-10 w-10 text-destructive/60" />
        <p className="font-semibold text-lg">Access Denied</p>
        <p className="text-sm text-muted-foreground max-w-sm">
          You are not authorized to view files for this project. Only contract
          participants can access the workspace.
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <div
        className={`flex flex-col items-center justify-center py-16 gap-4 text-center ${className}`}
      >
        <AlertCircle className="h-10 w-10 text-destructive/60" />
        <p className="font-semibold">Failed to load files</p>
        <p className="text-sm text-muted-foreground">{error}</p>
        {contractId && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setError(null);
              setLoading(true);
              loadFiles(contractId).finally(() => setLoading(false));
            }}
          >
            Retry
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className={`space-y-6 ${className}`}>
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            placeholder="Search files or uploader…"
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              onClick={() => setSearch("")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowFilterPanel((v) => !v)}
          className="shrink-0 gap-1.5"
        >
          <Filter className="h-3.5 w-3.5" />
          Filter
          {showFilterPanel ? (
            <ChevronUp className="h-3 w-3" />
          ) : (
            <ChevronDown className="h-3 w-3" />
          )}
        </Button>
      </div>

      {/* Filter panel */}
      {showFilterPanel && (
        <Card className="p-4 bg-card/50 border-border/40">
          <div className="flex flex-wrap gap-2 items-center">
            <span className="text-xs text-muted-foreground font-medium uppercase tracking-wider">
              Milestone:
            </span>
            {[
              { key: "all", label: "All" },
              { key: "unassigned", label: "Unassigned" },
              ...milestoneOptions.map(([key, label]) => ({ key, label })),
            ].map(({ key, label }) => (
              <button
                key={key}
                onClick={() => setSelectedMilestone(key)}
                className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                  selectedMilestone === key
                    ? "bg-secondary/20 border-secondary/40 text-secondary"
                    : "border-border/40 text-muted-foreground hover:border-border/70"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </Card>
      )}

      {/* Empty state */}
      {filteredFiles.length === 0 && (
        <div className="flex flex-col items-center justify-center py-16 gap-4 text-center">
          <FileText className="h-10 w-10 text-muted-foreground/40" />
          <p className="font-semibold">
            {files.length === 0 ? "No files yet" : "No files match your search"}
          </p>
          <p className="text-sm text-muted-foreground max-w-sm">
            {files.length === 0
              ? "Files uploaded to this project's contract will appear here, organized by milestone."
              : "Try adjusting your search or filter."}
          </p>
        </div>
      )}

      {/* File groups */}
      {groups.map((group) => (
        <div key={group.milestoneId ?? "unassigned"} className="space-y-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold">{group.title}</h3>
            {group.status && (
              <Badge variant="outline" className="text-[10px] capitalize">
                {group.status.replace("_", " ")}
              </Badge>
            )}
            <span className="text-xs text-muted-foreground">
              ({group.files.length} file
              {group.files.length !== 1 ? "s" : ""})
            </span>
          </div>

          <div className="space-y-2">
            {group.files.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                onPreview={setPreviewFile}
                onVersionHistory={setVersionFile}
              />
            ))}
          </div>
        </div>
      ))}

      {/* Modals */}
      <PreviewModal
        open={previewFile !== null}
        fileId={previewFile?.id ?? null}
        filename={previewFile?.original_filename ?? ""}
        mime={previewFile?.mime_type ?? ""}
        onClose={() => setPreviewFile(null)}
      />

      <VersionHistoryDrawer
        open={versionFile !== null}
        fileId={versionFile?.id ?? null}
        filename={versionFile?.original_filename ?? ""}
        onClose={() => setVersionFile(null)}
      />
    </div>
  );
}
