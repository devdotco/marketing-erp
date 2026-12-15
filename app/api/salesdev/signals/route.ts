import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { handleSignalsRequest, type SignalsDb } from "@/lib/salesdev/signals";

/**
 * SalesDeveloper (app.erp.io/sdr) → Marketing: outbound signals for its ranked
 * account feed. Authenticated by a signed SalesDeveloper service assertion
 * (lib/auth/salesdev-assertion.ts), never a session; read-only and scoped to
 * the workspace mirroring the assertion's organization. See lib/salesdev/signals.ts.
 */
export async function GET(req: NextRequest) {
  const { status, body } = await handleSignalsRequest(
    { method: "GET", authorization: req.headers.get("authorization"), body: "", search: req.nextUrl.searchParams },
    { db: prisma as unknown as SignalsDb, jsonNotNull: Prisma.AnyNull },
  );
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
