import { notFound } from 'next/navigation'
import { Footer } from '@/components/footer'
import { PublicFreelancerProfile } from '@/components/freelancer/public-freelancer-profile'
import { Navbar } from '@/components/navbar'

export default async function FreelancerProfilePage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const freelancerId = Number(id)
  if (!Number.isInteger(freelancerId) || freelancerId <= 0) notFound()

  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <PublicFreelancerProfile freelancerId={freelancerId} />
      <Footer />
    </main>
  )
}
