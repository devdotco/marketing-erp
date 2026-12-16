import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { BASE_PATH } from "@/lib/base-path";
import { recordOutboundActivation, vendorApiKey } from "@/lib/agent-handlers/on-approve";
import { runPostApproveChaining } from "@/lib/runs/approve-run";
import { handleDecisionRequest, type OutreachDb } from "@/lib/salesdev/outreach";

export const dynamic = "force-dynamic";

/**
 * SalesDeveloper (app.erp.io/sdr) → Marketing: one decision on one staged outbound delivery
 * (`{id}` = runId:prospectId:channel, URL-encoded). The body is read as raw text and checked
 * against the assertion's body digest before it is parsed. See lib/salesdev/outreach.ts and
 * lib/outbound/decide-delivery.ts.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.text();
  const pathname = req.nextUrl.pathname;
  const requestPath = pathname.startsWith(`${BASE_PATH}/`) ? pathname.slice(BASE_PATH.length) : pathname;

  const { status, body: out } = await handleDecisionRequest(
    { authorization: req.headers.get("authorization"), id, body, requestPath },
    {
      db: prisma as unknown as OutreachDb,
      decide: {
        getApiKey: vendorApiKey,
        recordActivation: recordOutboundActivation,
        postApprove: async (runId) => {
          const run = await prisma.agentRun.findUnique({ where: { id: runId }, include: { agentConfig: true } });
          if (run) await runPostApproveChaining(run);
        },
      },
    },
  );
  return NextResponse.json(out, { status, headers: { "Cache-Control": "no-store" } });
}
