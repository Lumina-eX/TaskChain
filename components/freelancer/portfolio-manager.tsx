'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ExternalLink,
  FolderKanban,
  ImageIcon,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import {
  portfolioProjectSchema,
  validatePortfolioImage,
  type PortfolioProject,
  type PortfolioProjectInput,
} from '@/lib/portfolio-validation'

interface PortfolioManagerProps {
  freelancerId?: number
  publicOnly?: boolean
}

interface FormErrors {
  title?: string
  description?: string
  technologies?: string
  externalUrl?: string
  repositoryUrl?: string
  coverImage?: string
}

interface PortfolioFormProps {
  project?: PortfolioProject
  onCancel: () => void
  onSave: (
    input: PortfolioProjectInput,
    coverImage: File | null,
    onProgress: (percent: number) => void,
  ) => Promise<void>
}

function errorMessage(payload: unknown, fallback: string): string {
  if (
    payload &&
    typeof payload === 'object' &&
    'error' in payload &&
    typeof payload.error === 'string'
  ) {
    return payload.error
  }
  return fallback
}

function uploadProject(
  method: 'POST' | 'PATCH',
  url: string,
  form: FormData,
  onProgress: (percent: number) => void,
): Promise<PortfolioProject> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(method, url)
    xhr.withCredentials = true
    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100))
      }
    })
    xhr.addEventListener('load', () => {
      let payload: unknown
      try {
        payload = JSON.parse(xhr.responseText)
      } catch {
        reject(new Error('The server returned an invalid response'))
        return
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const data =
          payload && typeof payload === 'object' && 'data' in payload
            ? payload.data
            : null
        if (data) {
          resolve(data as PortfolioProject)
          return
        }
      }
      reject(new Error(errorMessage(payload, 'Unable to save project')))
    })
    xhr.addEventListener('error', () =>
      reject(new Error('Network error while saving project')),
    )
    xhr.addEventListener('abort', () => reject(new Error('Upload was cancelled')))
    xhr.send(form)
  })
}

function PortfolioForm({ project, onCancel, onSave }: PortfolioFormProps) {
  const [title, setTitle] = useState(project?.title ?? '')
  const [description, setDescription] = useState(project?.description ?? '')
  const [technologies, setTechnologies] = useState(
    project?.technologies.join(', ') ?? '',
  )
  const [externalUrl, setExternalUrl] = useState(project?.externalUrl ?? '')
  const [repositoryUrl, setRepositoryUrl] = useState(
    project?.repositoryUrl ?? '',
  )
  const [status, setStatus] = useState<'draft' | 'published'>(
    project?.status ?? 'draft',
  )
  const [coverImage, setCoverImage] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(
    project?.coverImageUrl ?? null,
  )
  const [errors, setErrors] = useState<FormErrors>({})
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState(0)
  const [saveError, setSaveError] = useState<string | null>(null)
  const objectUrlRef = useRef<string | null>(null)

  useEffect(
    () => () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    },
    [],
  )

  function selectImage(file: File | undefined) {
    if (!file) return
    const message = validatePortfolioImage(file)
    if (message) {
      setErrors((current) => ({ ...current, coverImage: message }))
      return
    }
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    objectUrlRef.current = URL.createObjectURL(file)
    setCoverImage(file)
    setPreviewUrl(objectUrlRef.current)
    setErrors((current) => ({ ...current, coverImage: undefined }))
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaveError(null)
    const input = {
      title,
      description,
      technologies: technologies
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
      externalUrl,
      repositoryUrl,
      status,
    }
    const parsed = portfolioProjectSchema.safeParse(input)
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors
      setErrors({
        title: fieldErrors.title?.[0],
        description: fieldErrors.description?.[0],
        technologies: fieldErrors.technologies?.[0],
        externalUrl: fieldErrors.externalUrl?.[0],
        repositoryUrl: fieldErrors.repositoryUrl?.[0],
      })
      return
    }
    setErrors({})
    setSaving(true)
    setProgress(0)
    try {
      await onSave(parsed.data, coverImage, setProgress)
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : 'Unable to save project',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="portfolio-title">Title</Label>
        <Input
          id="portfolio-title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          aria-invalid={Boolean(errors.title)}
          aria-describedby={errors.title ? 'portfolio-title-error' : undefined}
        />
        {errors.title && (
          <p id="portfolio-title-error" className="text-sm text-destructive">
            {errors.title}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="portfolio-description">Description</Label>
        <textarea
          id="portfolio-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          aria-invalid={Boolean(errors.description)}
          className="min-h-28 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        />
        {errors.description && (
          <p className="text-sm text-destructive">{errors.description}</p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="portfolio-technologies">Technologies</Label>
        <Input
          id="portfolio-technologies"
          value={technologies}
          onChange={(event) => setTechnologies(event.target.value)}
          placeholder="React, TypeScript, PostgreSQL"
          aria-invalid={Boolean(errors.technologies)}
        />
        <p className="text-xs text-muted-foreground">Separate technologies with commas.</p>
        {errors.technologies && (
          <p className="text-sm text-destructive">{errors.technologies}</p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="portfolio-live-url">Project link</Label>
          <Input
            id="portfolio-live-url"
            value={externalUrl}
            onChange={(event) => setExternalUrl(event.target.value)}
            placeholder="https://example.com"
          />
          {errors.externalUrl && (
            <p className="text-sm text-destructive">{errors.externalUrl}</p>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor="portfolio-repository-url">Repository link</Label>
          <Input
            id="portfolio-repository-url"
            value={repositoryUrl}
            onChange={(event) => setRepositoryUrl(event.target.value)}
            placeholder="https://github.com/example/project"
          />
          {errors.repositoryUrl && (
            <p className="text-sm text-destructive">{errors.repositoryUrl}</p>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="portfolio-status">Visibility</Label>
        <select
          id="portfolio-status"
          value={status}
          onChange={(event) =>
            setStatus(event.target.value as 'draft' | 'published')
          }
          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
        >
          <option value="draft">Draft</option>
          <option value="published">Published</option>
        </select>
      </div>

      <div className="space-y-2">
        <Label htmlFor="portfolio-cover-image">Cover image</Label>
        <Input
          id="portfolio-cover-image"
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          onChange={(event) => selectImage(event.target.files?.[0])}
        />
        {errors.coverImage && (
          <p className="text-sm text-destructive">{errors.coverImage}</p>
        )}
        {previewUrl && (
          <div className="overflow-hidden rounded-lg border border-border">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={previewUrl}
              alt="Cover image preview"
              className="h-40 w-full object-cover"
            />
          </div>
        )}
      </div>

      {saving && (
        <div className="space-y-2" aria-live="polite">
          <p className="text-sm text-muted-foreground">Uploading… {progress}%</p>
          <Progress value={progress} />
        </div>
      )}
      {saveError && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {saveError}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          {saving ? 'Saving…' : project ? 'Save changes' : 'Add project'}
        </Button>
      </DialogFooter>
    </form>
  )
}

function PortfolioCard({
  project,
  owner,
  index,
  count,
  onEdit,
  onDelete,
  onMove,
}: {
  project: PortfolioProject
  owner: boolean
  index: number
  count: number
  onEdit: () => void
  onDelete: () => void
  onMove: (direction: -1 | 1) => void
}) {
  const [imageFailed, setImageFailed] = useState(false)
  return (
    <article className="overflow-hidden rounded-2xl border border-border/70 bg-card/70 shadow-sm">
      <div className="relative aspect-[16/9] bg-muted">
        {project.coverImageUrl && !imageFailed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={project.coverImageUrl}
            alt=""
            className="h-full w-full object-cover"
            onError={() => setImageFailed(true)}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-muted-foreground">
            <ImageIcon className="size-10" />
          </div>
        )}
        {owner && (
          <Badge className="absolute right-3 top-3" variant="secondary">
            {project.status}
          </Badge>
        )}
      </div>
      <div className="space-y-4 p-5">
        <div>
          <h3 className="text-lg font-semibold text-foreground">{project.title}</h3>
          <p className="mt-2 line-clamp-4 text-sm leading-relaxed text-muted-foreground">
            {project.description}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {project.technologies.map((technology) => (
            <Badge key={technology} variant="secondary">
              {technology}
            </Badge>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {project.externalUrl && (
            <Button asChild variant="outline" size="sm">
              <a href={project.externalUrl} target="_blank" rel="noopener noreferrer">
                View project <ExternalLink className="ml-2 size-3.5" />
              </a>
            </Button>
          )}
          {project.repositoryUrl && (
            <Button asChild variant="ghost" size="sm">
              <a href={project.repositoryUrl} target="_blank" rel="noopener noreferrer">
                Repository <ExternalLink className="ml-2 size-3.5" />
              </a>
            </Button>
          )}
        </div>
        {owner && (
          <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
            <Button variant="outline" size="sm" onClick={onEdit}>
              <Pencil className="mr-2 size-3.5" /> Edit
            </Button>
            <Button variant="outline" size="sm" onClick={onDelete}>
              <Trash2 className="mr-2 size-3.5" /> Delete
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onMove(-1)}
              disabled={index === 0}
              aria-label={`Move ${project.title} up`}
            >
              <ArrowUp className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onMove(1)}
              disabled={index === count - 1}
              aria-label={`Move ${project.title} down`}
            >
              <ArrowDown className="size-4" />
            </Button>
          </div>
        )}
      </div>
    </article>
  )
}

export function PortfolioManager({
  freelancerId,
  publicOnly = false,
}: PortfolioManagerProps) {
  const [projects, setProjects] = useState<PortfolioProject[]>([])
  const [owner, setOwner] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<PortfolioProject | undefined>()
  const [deleting, setDeleting] = useState<PortfolioProject | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      if (publicOnly) {
        if (!freelancerId) throw new Error('Freelancer id is required')
        const response = await fetch(
          `/api/public/freelancers/${freelancerId}/portfolio`,
          { cache: 'no-store' },
        )
        if (!response.ok) throw new Error('Unable to load published projects')
        const payload = (await response.json()) as { data: PortfolioProject[] }
        setProjects(payload.data)
        setOwner(false)
      } else {
        const authResponse = await fetch('/api/auth/me', {
          credentials: 'include',
          cache: 'no-store',
        })
        if (!authResponse.ok) {
          setOwner(false)
          setProjects([])
          setError('Sign in to manage your portfolio.')
          return
        }
        setOwner(true)
        const response = await fetch('/api/freelancer/portfolio', {
          credentials: 'include',
          cache: 'no-store',
        })
        if (!response.ok) throw new Error('Unable to load portfolio')
        const payload = (await response.json()) as { data: PortfolioProject[] }
        setProjects(payload.data)
      }
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : 'Unable to load portfolio',
      )
    } finally {
      setLoading(false)
    }
  }, [freelancerId, publicOnly])

  useEffect(() => {
    void load()
  }, [load])

  function openCreate() {
    setEditing(undefined)
    setDialogOpen(true)
  }

  function openEdit(project: PortfolioProject) {
    setEditing(project)
    setDialogOpen(true)
  }

  async function save(
    input: PortfolioProjectInput,
    coverImage: File | null,
    onProgress: (percent: number) => void,
  ) {
    const form = new FormData()
    form.set('title', input.title)
    form.set('description', input.description)
    form.set('technologies', JSON.stringify(input.technologies))
    form.set('externalUrl', input.externalUrl ?? '')
    form.set('repositoryUrl', input.repositoryUrl ?? '')
    form.set('status', input.status)
    if (coverImage) form.set('coverImage', coverImage)

    const project = await uploadProject(
      editing ? 'PATCH' : 'POST',
      editing
        ? `/api/freelancer/portfolio/${editing.id}`
        : '/api/freelancer/portfolio',
      form,
      onProgress,
    )
    setProjects((current) =>
      editing
        ? current.map((item) => (item.id === project.id ? project : item))
        : [...current, project],
    )
    setDialogOpen(false)
  }

  async function removeProject() {
    if (!deleting) return
    setDeleteError(null)
    try {
      const response = await fetch(`/api/freelancer/portfolio/${deleting.id}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      if (!response.ok) throw new Error('Unable to delete project')
      setProjects((current) => current.filter((item) => item.id !== deleting.id))
      setDeleting(null)
    } catch (deleteFailure) {
      setDeleteError(
        deleteFailure instanceof Error
          ? deleteFailure.message
          : 'Unable to delete project',
      )
    }
  }

  async function moveProject(projectId: number, direction: -1 | 1) {
    const previous = projects
    const index = previous.findIndex((item) => item.id === projectId)
    const target = index + direction
    if (target < 0 || target >= previous.length) return
    const optimistic = [...previous]
    const [item] = optimistic.splice(index, 1)
    optimistic.splice(target, 0, item)
    setProjects(optimistic)
    setError(null)
    try {
      const response = await fetch('/api/freelancer/portfolio/reorder', {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderedIds: optimistic.map((item) => item.id) }),
      })
      if (!response.ok) throw new Error('Unable to save the new order')
    } catch (reorderError) {
      setProjects(previous)
      setError(
        reorderError instanceof Error
          ? reorderError.message
          : 'Unable to save the new order',
      )
    }
  }

  return (
    <section className="rounded-2xl border border-border/70 bg-card/50 p-5 shadow-lg shadow-black/10">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            {owner ? 'Portfolio manager' : 'Selected work'}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {owner
              ? 'Curate published projects and keep drafts private.'
              : 'Published projects from this freelancer.'}
          </p>
        </div>
        {owner && (
          <Button onClick={openCreate}>
            <Plus className="mr-2 size-4" /> Add project
          </Button>
        )}
      </div>

      {error && (
        <div role="alert" className="mb-5 flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
          <AlertCircle className="size-4 shrink-0" /> {error}
        </div>
      )}

      {loading ? (
        <div className="grid gap-5 md:grid-cols-2" aria-label="Loading portfolio">
          {[0, 1].map((item) => (
            <div key={item} className="h-80 animate-pulse rounded-2xl bg-muted" />
          ))}
        </div>
      ) : projects.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center">
          <FolderKanban className="mx-auto mb-3 size-10 text-muted-foreground" />
          <h3 className="font-medium text-foreground">No portfolio projects yet</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {owner ? 'Add your first project to start your showcase.' : 'No published work is available.'}
          </p>
        </div>
      ) : (
        <div className="grid gap-5 md:grid-cols-2">
          {projects.map((project, index) => (
            <PortfolioCard
              key={project.id}
              project={project}
              owner={owner}
              index={index}
              count={projects.length}
              onEdit={() => openEdit(project)}
              onDelete={() => {
                setDeleteError(null)
                setDeleting(project)
              }}
              onMove={(direction) => void moveProject(project.id, direction)}
            />
          ))}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit project' : 'Add project'}</DialogTitle>
            <DialogDescription>
              Published projects appear on your public freelancer profile.
            </DialogDescription>
          </DialogHeader>
          <PortfolioForm
            project={editing}
            onCancel={() => setDialogOpen(false)}
            onSave={save}
          />
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this project?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the project from your portfolio and cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <p role="alert" className="text-sm text-destructive">{deleteError}</p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void removeProject()}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
