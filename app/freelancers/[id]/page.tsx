import type { Metadata } from 'next'
import { PortfolioManager } from '@/components/freelancer/portfolio-manager'

export const metadata: Metadata = {
  title: 'Freelancer Portfolio | TaskChain',
  description: 'View published freelancer portfolio projects.',
}

export default async function PublicFreelancerPortfolioPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const freelancerId = Number(id)

  if (!Number.isInteger(freelancerId) || freelancerId <= 0) {
    return (
      <main className="mx-auto min-h-screen max-w-3xl px-4 py-20">
        <p className="text-destructive">Invalid freelancer id.</p>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <PortfolioManager freelancerId={freelancerId} publicOnly />
      </div>
    </main>
  )
}
