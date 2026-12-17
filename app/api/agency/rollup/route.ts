import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { handleRollupRequest, type RollupDb } from "@/lib/agency/rollup";

/**
 * app.erp.io/agency → Marketing: one client workspace's counts for the agency
 * dashboard. Authenticated by a shell-signed agency assertion
 * (lib/auth/agency-assertion.ts), never a session; read-only and scoped to the
 * workspace mirroring the token's `sub`. See lib/agency/rollup.ts.
 */
export async function GET(req: NextRequest) {
  const { status, body } = await handleRollupRequest(
    { method: "GET", authorization: req.headers.get("authorization"), search: req.nextUrl.searchParams },
    { db: prisma as unknown as RollupDb },
  );
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
