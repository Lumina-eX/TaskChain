import { NextRequest, NextResponse } from 'next/server';
import { getAvailability } from '@/lib/freelancers/availability';

export const dynamic = 'force-dynamic';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> | { id: string } }
) {
  try {
    const resolvedParams = await Promise.resolve(context.params);
    const id = resolvedParams?.id;

    if (!id || typeof id !== 'string' || !ID_PATTERN.test(id)) {
      return NextResponse.json(
        { error: 'Invalid freelancer id' },
        { status: 400 }
      );
    }

    const availability = await getAvailability(id);

    if (!availability) {
      return NextResponse.json(
        { error: 'Freelancer not found' },
        { status: 404 }
      );
    }

    const publicAvailability = {
      freelancerId: availability.freelancerId ?? id,
      status: availability.status,
      weeklyHours: availability.weeklyHours,
      nextAvailableDate: availability.nextAvailableDate ?? null,
      timezone: availability.timezone,
      maxConcurrentProjects: availability.maxConcurrentProjects,
      updatedAt: availability.updatedAt ?? null,
    };

    return NextResponse.json(
      { availability: publicAvailability },
      {
        status: 200,
        headers: {
          'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
        },
      }
    );
  } catch (error) {
    console.error('Failed to get freelancer availability:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}