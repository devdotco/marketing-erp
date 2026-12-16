import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { handleDraftsRequest, type OutreachDb } from "@/lib/salesdev/outreach";

export const dynamic = "force-dynamic";

/**
 * SalesDeveloper (app.erp.io/sdr) → Marketing: staged Outbound Email / LinkedIn deliveries for its
 * Outreach review queue. Signed SalesDeveloper service assertion only (lib/auth/salesdev-assertion.ts),
 * never a session; scoped to the workspace mirroring the assertion's organization. See
 * lib/salesdev/outreach.ts.
 */
export async function GET(req: NextRequest) {
  const { status, body } = await handleDraftsRequest(
    { authorization: req.headers.get("authorization"), search: req.nextUrl.searchParams },
    { db: prisma as unknown as OutreachDb },
  );
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
