"use client";

import { useCallback, useEffect, useState, useMemo } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { ProposalStatusBadge } from "./proposal-status-badge";
import { ProposalConfirmDialog } from "./proposal-confirm-dialog";
import { ProposalComparisonSkeleton } from "./proposal-comparison-skeleton";
import { ProposalEmptyState } from "./proposal-empty-state";
import type { Proposal } from "@/lib/proposals";
import { Star, Clock, DollarSign, Briefcase, ChevronLeft, ChevronRight } from "lucide-react";

interface Props {
  projectId: string;
}

export function ProposalComparisonView({ projectId }: Props) {
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [shortlistedIds, setShortlistedIds] = useState<Set<string>>(new Set());
  const [compareOffset, setCompareOffset] = useState(0);
  const [pendingAction, setPendingAction] = useState<{
    proposal: Proposal;
    action: "shortlist" | "accept" | "reject";
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const COMPARE_SLOTS = 3; // Number of proposals to show side-by-side

  const loadProposals = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: "1", pageSize: "100" });
      const response = await fetch(`/api/projects/${projectId}/proposals?${params}`);
      const body = await response.json();
      if (!response.ok || !body.success) {
        throw new Error(body.errors?.[0]?.message ?? "Failed to load proposals");
      }
      const loadedProposals = body.data.proposals;
      setProposals(loadedProposals);
      
      // Initialize shortlisted IDs from loaded proposals
      const shortlisted = new Set(
        loadedProposals.filter((p: Proposal) => p.status === "under_review").map((p: Proposal) => p.id)
      );
      setShortlistedIds(shortlisted);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to load proposals");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadProposals();
  }, [loadProposals]);

  const eligibleProposals = useMemo(() => {
    return proposals.filter(
      (p) => p.status !== "accepted" && p.status !== "rejected"
    );
  }, [proposals]);

  const selectedProposals = useMemo(() => {
    if (selectedIds.size === 0) return eligibleProposals;
    return eligibleProposals.filter((p) => selectedIds.has(p.id));
  }, [eligibleProposals, selectedIds]);

  const compareProposals = useMemo(() => {
    return selectedProposals.slice(compareOffset, compareOffset + COMPARE_SLOTS);
  }, [selectedProposals, compareOffset]);

  const toggleSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      // Reset offset when selection changes
      setCompareOffset(0);
      return next;
    });
  };

  const toggleShortlist = async (proposal: Proposal) => {
    const isCurrentlyShortlisted = shortlistedIds.has(proposal.id);
    const newStatus = isCurrentlyShortlisted ? "submitted" : "under_review";

    try {
      const res = await fetch(`/api/proposals/${proposal.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      const body = await res.json();
      if (!res.ok || !body.success) {
        toast.error(body.errors?.[0]?.message ?? "Action failed");
        return;
      }
      
      setShortlistedIds((prev) => {
        const next = new Set(prev);
        if (isCurrentlyShortlisted) {
          next.delete(proposal.id);
          toast.success("Removed from shortlist");
        } else {
          next.add(proposal.id);
          toast.success("Added to shortlist");
        }
        return next;
      });
      
      await loadProposals();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Action failed");
    }
  };

  const confirmAction = async () => {
    if (!pendingAction) return;
    setSubmitting(true);
    try {
      const { proposal, action } = pendingAction;
      const status = action === "shortlist" ? "under_review" : action === "accept" ? "accepted" : "rejected";
      
      const res = await fetch(`/api/proposals/${proposal.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const body = await res.json();
      if (!res.ok || !body.success) {
        toast.error(body.errors?.[0]?.message ?? "Action failed");
        setPendingAction(null);
        await loadProposals();
        return;
      }
      
      toast.success(action === "shortlist" ? "Proposal shortlisted" : `Proposal ${action}ed`);
      setPendingAction(null);
      await loadProposals();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Action failed");
      setPendingAction(null);
      await loadProposals();
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrevious = () => {
    setCompareOffset((prev) => Math.max(0, prev - 1));
  };

  const handleNext = () => {
    setCompareOffset((prev) => Math.min(selectedProposals.length - COMPARE_SLOTS, prev + 1));
  };

  if (loading) {
    return <ProposalComparisonSkeleton />;
  }

  if (eligibleProposals.length === 0) {
    return <ProposalEmptyState filtered={false} />;
  }

  return (
    <div className="space-y-6">
      {/* Selection Panel */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-lg font-semibold">Select Proposals to Compare</h3>
              <p className="text-sm text-muted-foreground">
                {selectedIds.size === 0
                  ? `Showing all ${eligibleProposals.length} eligible proposals`
                  : `${selectedIds.size} proposal${selectedIds.size !== 1 ? "s" : ""} selected`}
              </p>
            </div>
            {selectedIds.size > 0 && (
              <Button variant="outline" size="sm" onClick={() => setSelectedIds(new Set())}>
                Clear Selection
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <ScrollArea className="h-[200px] pr-4">
            <div className="space-y-2">
              {eligibleProposals.map((proposal) => {
                const isSelected = selectedIds.has(proposal.id);
                const isShortlisted = shortlistedIds.has(proposal.id);
                return (
                  <div
                    key={proposal.id}
                    className={`flex items-center gap-3 rounded-lg border p-3 transition-colors ${
                      isSelected ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                    }`}
                  >
                    <Checkbox
                      checked={isSelected}
                      onCheckedChange={() => toggleSelection(proposal.id)}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium truncate">{proposal.freelancerName}</span>
                        <ProposalStatusBadge status={proposal.status} />
                      </div>
                      <div className="flex items-center gap-4 text-xs text-muted-foreground">
                        <span>{proposal.budget.toFixed(2)} USDC</span>
                        <span>·</span>
                        <span>{proposal.deliveryTime} days</span>
                        <span>·</span>
                        <span>{(proposal.freelancerRating ?? 0).toFixed(1)} / 5</span>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant={isShortlisted ? "default" : "outline"}
                      onClick={() => toggleShortlist(proposal)}
                    >
                      {isShortlisted ? "Shortlisted" : "Shortlist"}
                    </Button>
                  </div>
                );
              })}
            </div>
          </ScrollArea>
        </CardContent>
      </Card>

      {/* Comparison View */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold">Side-by-Side Comparison</h3>
          {selectedProposals.length > COMPARE_SLOTS && (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={handlePrevious}
                disabled={compareOffset === 0}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-sm text-muted-foreground">
                {compareOffset + 1}-{Math.min(compareOffset + COMPARE_SLOTS, selectedProposals.length)} of{" "}
                {selectedProposals.length}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={handleNext}
                disabled={compareOffset + COMPARE_SLOTS >= selectedProposals.length}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>

        {compareProposals.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center">
              <p className="text-muted-foreground">
                Select proposals from the list above to compare them side-by-side.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {compareProposals.map((proposal) => {
              const isShortlisted = shortlistedIds.has(proposal.id);
              return (
                <Card key={proposal.id} className="flex flex-col">
                  <CardHeader className="pb-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium">
                          {proposal.freelancerName
                            ?.split(" ")
                            .map((s) => s[0])
                            .slice(0, 2)
                            .join("")
                            .toUpperCase() || "FL"}
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold truncate">{proposal.freelancerName}</p>
                          <ProposalStatusBadge status={proposal.status} />
                        </div>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="flex-1 space-y-4">
                    {/* Key Metrics */}
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 text-sm">
                        <DollarSign className="h-4 w-4 text-muted-foreground" />
                        <span className="text-muted-foreground">Budget:</span>
                        <span className="font-semibold ml-auto">
                          {proposal.budget.toFixed(2)} USDC
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-sm">
                        <Clock className="h-4 w-4 text-muted-foreground" />
                        <span className="text-muted-foreground">Delivery:</span>
                        <span className="font-semibold ml-auto">{proposal.deliveryTime} days</span>
                      </div>
                      <div className="flex items-center gap-2 text-sm">
                        <Star className="h-4 w-4 text-muted-foreground" />
                        <span className="text-muted-foreground">Rating:</span>
                        <span className="font-semibold ml-auto">
                          {(proposal.freelancerRating ?? 0).toFixed(1)} / 5.0
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-sm">
                        <Briefcase className="h-4 w-4 text-muted-foreground" />
                        <span className="text-muted-foreground">Completed Jobs:</span>
                        <span className="font-semibold ml-auto">
                          {proposal.freelancerPastContracts ?? 0}
                        </span>
                      </div>
                    </div>

                    <Separator />

                    {/* Skills */}
                    {(proposal.freelancerSkills ?? []).length > 0 && (
                      <div>
                        <p className="text-xs font-medium text-muted-foreground mb-2">Skills</p>
                        <div className="flex flex-wrap gap-1">
                          {(proposal.freelancerSkills ?? []).slice(0, 6).map((skill) => (
                            <span
                              key={skill}
                              className="rounded-full bg-muted px-2 py-1 text-xs"
                            >
                              {skill}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    <Separator />

                    {/* Cover Letter Preview */}
                    <div>
                      <p className="text-xs font-medium text-muted-foreground mb-2">
                        Cover Letter
                      </p>
                      <p className="text-sm text-muted-foreground line-clamp-3">
                        {proposal.message}
                      </p>
                    </div>

                    {/* Milestones */}
                    {proposal.milestones && proposal.milestones.length > 0 && (
                      <>
                        <Separator />
                        <div>
                          <p className="text-xs font-medium text-muted-foreground mb-2">
                            Milestones ({proposal.milestones.length})
                          </p>
                          <div className="space-y-1">
                            {proposal.milestones.slice(0, 3).map((milestone, idx) => (
                              <div
                                key={idx}
                                className="flex justify-between text-xs"
                              >
                                <span className="text-muted-foreground truncate">
                                  {milestone.title}
                                </span>
                                <span className="font-medium shrink-0 ml-2">
                                  {milestone.amount.toFixed(2)} USDC
                                </span>
                              </div>
                            ))}
                            {proposal.milestones.length > 3 && (
                              <p className="text-xs text-muted-foreground">
                                +{proposal.milestones.length - 3} more
                              </p>
                            )}
                          </div>
                        </div>
                      </>
                    )}

                    <Separator />

                    {/* Actions */}
                    <div className="flex flex-col gap-2 pt-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          window.location.href = `/freelancers/${proposal.freelancerId}`;
                        }}
                      >
                        View Full Profile
                      </Button>
                      <Button
                        variant={isShortlisted ? "default" : "outline"}
                        size="sm"
                        onClick={() => toggleShortlist(proposal)}
                        disabled={submitting}
                      >
                        {isShortlisted ? "Remove from Shortlist" : "Add to Shortlist"}
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => setPendingAction({ proposal, action: "accept" })}
                        disabled={submitting}
                      >
                        Accept Proposal
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => setPendingAction({ proposal, action: "reject" })}
                        disabled={submitting}
                      >
                        Reject Proposal
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      <ProposalConfirmDialog
        open={!!pendingAction}
        action={pendingAction?.action ?? null}
        freelancerName={pendingAction?.proposal.freelancerName ?? "this freelancer"}
        submitting={submitting}
        onCancel={() => !submitting && setPendingAction(null)}
        onConfirm={confirmAction}
      />
    </div>
  );
}
