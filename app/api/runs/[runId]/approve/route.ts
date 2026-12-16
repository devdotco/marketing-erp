import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireWorkspaceAccess } from "@/lib/actions/workspace";
import { getOnApprove } from "@/lib/agent-handlers/on-approve";
import { approveRun } from "@/lib/runs/approve-run";
import { AgentInputError } from "@/lib/ai/errors";
import { checkOutput } from "@/lib/agents/integrity";

export const dynamic = "force-dynamic";

/**
 * Approve a run.
 *
 * For most agents this only changes the status. For agents with an approval hook (Email
 * Marketing's Instantly/Apollo/erp.io CRM channels) approval is what SENDS — it moves leads into a
 * live campaign or enrols contacts in a sequence. So:
 *
 *  - Only a workspace admin may approve a run whose approval has a side effect: the same bar as
 *    connecting the integration whose credits and sender reputation it spends.
 *  - The run is CLAIMED atomically before the side effect runs. Two approvals in flight at once (a
 *    double-click, a retry after a timeout, two tabs) used to both pass the AWAITING_APPROVAL
 *    check and both activate. Now exactly one request wins the compare-and-swap; the other gets a
 *    409 and does nothing.
 *  - The activated output is written the moment the side effect returns, with retries. If that
 *    write still fails, the run stays APPROVED — never back in AWAITING_APPROVAL — so nobody can
 *    click Approve again and send a second time.
 *  - If the side effect itself fails, the claim is released back to AWAITING_APPROVAL with the
 *    error, so the person can fix the cause (reconnect, add a segment) and approve again. Each
 *    activate*() also refuses to run twice once it has recorded activatedAt.
 *
 * The claim → hook → persist → chaining steps live in lib/runs/approve-run.ts (shared with
 * per-delivery decisions from SalesDeveloper); this route keeps the auth and checks and maps the
 * outcome to the same responses as before.
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { runId } = await params;

  const run = await prisma.agentRun.findUnique({ where: { id: runId }, include: { agentConfig: true } });
  if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const onApprove = getOnApprove(run.agentConfig.agentSlug);
  await requireWorkspaceAccess(run.workspaceId, onApprove ? "WORKSPACE_ADMIN" : "OPERATOR");

  if (run.status !== "AWAITING_APPROVAL") {
    return NextResponse.json({ error: `Run is ${run.status}, not awaiting approval` }, { status: 400 });
  }

  // A cut-off or empty output is never approvable. The worker now fails such
  // runs before they reach review; this catches the ones saved before it did.
  const { blocking } = checkOutput(run.output);
  if (blocking.length > 0) {
    return NextResponse.json(
      { error: `This output can't be approved: ${blocking.join(" ")} Reject it and run the agent again.` },
      { status: 422 },
    );
  }

  const outcome = await approveRun(run, session.user.id ?? null);
  switch (outcome.kind) {
    case "approved":
      return NextResponse.json(outcome.run);
    case "conflict":
      return NextResponse.json({ error: "This run is already being approved" }, { status: 409 });
    case "hook_failed":
      if (outcome.error instanceof AgentInputError) {
        return NextResponse.json({ error: outcome.error.message, hint: outcome.error.hint, code: outcome.error.code }, { status: 422 });
      }
      return NextResponse.json({ error: outcome.message }, { status: 500 });
    case "persist_failed":
      return NextResponse.json(
        { error: "Approved and sent, but the confirmation could not be saved. Do not re-run; contact support to reconcile." },
        { status: 500 },
      );
  }
}
