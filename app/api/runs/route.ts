import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { createAgentRun } from "@/lib/agents/create-run";
import { AGENT_DISABLED_MESSAGE, startAgentRun } from "@/lib/agents/start-run";
import { getActiveWorkspaceId, requireWorkspaceAccess } from "@/lib/actions/workspace";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json();
  const { workspaceId: bodyWsId, agentSlug, agentConfigId: _agentConfigId, input } = body as {
    workspaceId?: string;
    agentSlug: string;
    agentConfigId?: string;
    input?: Record<string, unknown>;
  };

  const workspaceId = bodyWsId ?? await getActiveWorkspaceId();
  if (!workspaceId) return NextResponse.json({ error: "No workspace" }, { status: 400 });

  await requireWorkspaceAccess(workspaceId, "OPERATOR");

  // Find or create the agent config, refuse a disabled one, create + enqueue — shared with
  // SalesDeveloper's play start (lib/salesdev/plays.ts) via lib/agents/start-run.ts.
  const started = await startAgentRun(
    { workspaceId, agentSlug, input, triggeredBy: session.user.id!, missingConfig: "create" },
    { db: prisma, createRun: createAgentRun },
  );

  if (!started.ok) {
    return NextResponse.json({ error: AGENT_DISABLED_MESSAGE }, { status: 400 });
  }

  return NextResponse.json({ runId: started.runId }, { status: 201 });
}

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const workspaceId = searchParams.get("workspaceId") ?? await getActiveWorkspaceId();
  const status = searchParams.get("status");
  const agentSlug = searchParams.get("agent");
  const page = Number(searchParams.get("page") ?? "1");
  const limit = Math.min(Number(searchParams.get("limit") ?? "20"), 100);

  if (!workspaceId) return NextResponse.json({ error: "No workspace" }, { status: 400 });
  await requireWorkspaceAccess(workspaceId);

  const where = {
    workspaceId,
    ...(status ? { status: status as never } : {}),
    ...(agentSlug ? { agentConfig: { agentSlug } } : {}),
  };

  const [runs, total] = await Promise.all([
    prisma.agentRun.findMany({
      where,
      include: { agentConfig: { select: { agentSlug: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.agentRun.count({ where }),
  ]);

  return NextResponse.json({ runs, total, page, limit });
}
