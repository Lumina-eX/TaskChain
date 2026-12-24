'use client'

import { useEffect, useState } from 'react'
import { AlertCircle, CalendarDays, Clock, Gauge, Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { AvailabilityStatus } from '@/lib/freelancerAvailability'

interface PublicProfile {
  id: number
  username: string
  bio: string | null
  skills: string[]
  availability: {
    status: AvailabilityStatus
    weeklyHours: number
    nextAvailableDate: string | null
    maxConcurrentProjects: number
  }
}

function statusLabel(status: AvailabilityStatus): string {
  if (status === 'busy') return 'Busy'
  if (status === 'unavailable') return 'Unavailable'
  return 'Available'
}

function formatDate(value: string | null): string {
  if (!value) return 'Not specified'
  const date = new Date(`${value}T00:00:00`)
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(date)
}

export function PublicFreelancerProfile({ freelancerId }: { freelancerId: number }) {
  const [profile, setProfile] = useState<PublicProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/public/freelancers/${freelancerId}`, { cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}))
        if (!response.ok) {
          throw new Error(
            (data as { error?: string }).error ?? 'Unable to load profile',
          )
        }
        return data as { data: PublicProfile }
      })
      .then((data) => {
        if (!cancelled) setProfile(data.data)
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(
            loadError instanceof Error ? loadError.message : 'Unable to load profile',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [freelancerId])

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center gap-2 text-muted-foreground" role="status">
        <Loader2 className="size-5 animate-spin" />
        Loading profile…
      </div>
    )
  }

  if (error || !profile) {
    return (
      <div role="alert" className="mx-auto flex max-w-2xl items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-destructive">
        <AlertCircle className="size-5 shrink-0" />
        {error ?? 'Profile unavailable'}
      </div>
    )
  }

  const availability = profile.availability
  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <CardTitle className="text-2xl">{profile.username}</CardTitle>
              {profile.bio && <p className="mt-2 text-muted-foreground">{profile.bio}</p>}
            </div>
            <Badge
              variant="outline"
              aria-label={`Availability: ${statusLabel(availability.status)}`}
              className="rounded-full"
            >
              {statusLabel(availability.status)}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-border/60 p-4">
              <Clock className="mb-2 size-5 text-primary" />
              <p className="text-sm text-muted-foreground">Weekly capacity</p>
              <p className="font-semibold">{availability.weeklyHours} hours</p>
            </div>
            <div className="rounded-xl border border-border/60 p-4">
              <CalendarDays className="mb-2 size-5 text-primary" />
              <p className="text-sm text-muted-foreground">Next available</p>
              <p className="font-semibold">{formatDate(availability.nextAvailableDate)}</p>
            </div>
            <div className="rounded-xl border border-border/60 p-4">
              <Gauge className="mb-2 size-5 text-primary" />
              <p className="text-sm text-muted-foreground">Concurrent projects</p>
              <p className="font-semibold">Up to {availability.maxConcurrentProjects}</p>
            </div>
          </div>
          {profile.skills.length > 0 && (
            <div>
              <h2 className="mb-3 font-semibold">Skills</h2>
              <div className="flex flex-wrap gap-2">
                {profile.skills.map((skill) => (
                  <Badge key={skill} variant="secondary">{skill}</Badge>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
