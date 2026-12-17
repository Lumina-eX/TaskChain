import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { UpdateAvailabilitySchema } from '@/lib/validations/availability';
import { updateAvailability } from '@/lib/services/freelancer-availability';
import { ZodError } from 'zod';

export async function PATCH(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const user = session.user as {
      id?: string;
      role?: string;
      freelancerId?: string;
    };

    if (user.role !== 'FREELANCER') {
      return NextResponse.json(
        { error: 'Forbidden: only freelancers can update availability' },
        { status: 403 }
      );
    }

    const freelancerId = user.freelancerId ?? user.id;

    if (!freelancerId) {
      return NextResponse.json(
        { error: 'Forbidden: freelancer profile not found for authenticated user' },
        { status: 403 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON body' },
        { status: 400 }
      );
    }

    const parsed = UpdateAvailabilitySchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'Validation failed',
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        { status: 400 }
      );
    }

    const data = parsed.data;

    // Ownership check: if the payload targets a different freelancer, reject.
    if (data.freelancerId && data.freelancerId !== freelancerId) {
      return NextResponse.json(
        { error: 'Forbidden: cannot update another freelancer\'s availability' },
        { status: 403 }
      );
    }

    const updated = await updateAvailability(freelancerId, data);

    if (!updated) {
      return NextResponse.json(
        { error: 'Freelancer not found' },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        availability: {
          freelancerId: updated.freelancerId,
          status: updated.status,
          weeklyHours: updated.weeklyHours,
          nextAvailableDate: updated.nextAvailableDate,
          timezone: updated.timezone,
          maxConcurrentProjects: updated.maxConcurrentProjects,
          updatedAt: updated.updatedAt,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof ZodError) {
      return NextResponse.json(
        {
          error: 'Validation failed',
          details: error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        { status: 400 }
      );
    }

    console.error('Error updating freelancer availability:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}