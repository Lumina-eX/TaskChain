import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { db as sql } from "@/lib/proposals/db";
import { verifyAccessToken } from "@/lib/auth/session";
import { ACCESS_TOKEN_COOKIE } from "@/lib/auth/constants";
import { ProposalComparisonView } from "@/components/proposals/proposal-comparison-view";

export default async function ProposalComparisonPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const jar = await cookies();
  const token = jar.get(ACCESS_TOKEN_COOKIE)?.value;
  if (!token) redirect("/login");

  const verified = verifyAccessToken(token);
  if (!verified) redirect("/login");

  const users = (await sql`
    SELECT id, role FROM users
    WHERE wallet_address = ${verified.walletAddress}
    LIMIT 1
  `) as { id: string; role: string }[];

  const user = users[0];
  if (!user) notFound();

  const isClient = user.role === "client" || user.role === "admin";
  if (!isClient) notFound();

  return (
    <div className="container mx-auto max-w-7xl py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">Compare Proposals</h1>
        <p className="text-sm text-muted-foreground">
          Side-by-side comparison of freelancer proposals to help you make an informed decision.
        </p>
      </header>
      <ProposalComparisonView projectId={projectId} />
    </div>
  );
}
