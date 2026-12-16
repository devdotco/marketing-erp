import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { BASE_PATH } from "@/lib/base-path";
import { createAgentRun } from "@/lib/agents/create-run";
import { handleStartPlayRequest, type PlaysDb } from "@/lib/salesdev/plays";

export const dynamic = "force-dynamic";

/**
 * SalesDeveloper (app.erp.io/sdr) → Marketing: start one Outbound Scout run for play `{slug}`, as a
 * person would from the Scout's Run modal. Needs the acting person (act.email). Sends nothing:
 * whatever the play goes on to draft is staged for the per-delivery review queue. The body is read
 * as raw text and checked against the assertion's body digest before it is parsed. See
 * lib/salesdev/plays.ts.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const body = await req.text();
  const pathname = req.nextUrl.pathname;
  const requestPath = pathname.startsWith(`${BASE_PATH}/`) ? pathname.slice(BASE_PATH.length) : pathname;

  const { status, body: out } = await handleStartPlayRequest(
    { authorization: req.headers.get("authorization"), slug, body, requestPath },
    { db: prisma as unknown as PlaysDb, createRun: createAgentRun },
  );
  return NextResponse.json(out, { status, headers: { "Cache-Control": "no-store" } });
}
