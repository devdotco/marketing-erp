import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { handlePlaysRequest, type PlaysDb } from "@/lib/salesdev/plays";

export const dynamic = "force-dynamic";

/**
 * SalesDeveloper (app.erp.io/sdr) → Marketing: the workspace's Outbound Engine plays, read-only.
 * Signed SalesDeveloper service assertion only (lib/auth/salesdev-assertion.ts), never a session;
 * scoped to the workspace mirroring the assertion's organization. See lib/salesdev/plays.ts.
 */
export async function GET(req: Request) {
  const { status, body } = await handlePlaysRequest(
    { authorization: req.headers.get("authorization") },
    { db: prisma as unknown as PlaysDb },
  );
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
