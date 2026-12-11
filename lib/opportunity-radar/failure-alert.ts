import sgMail from "@sendgrid/mail";
import { prisma } from "@/lib/prisma";
import { appUrl } from "@/lib/base-path";
import { failureStreak, shouldAlert } from "./streak";

export async function alertOnRepeatedFailures(agentConfigId: string): Promise<void> {
  const runs = await prisma.agentRun.findMany({
    where: { agentConfigId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { id: true, status: true, output: true, createdAt: true },
  });
  const streak = failureStreak(runs.map((r: { status: string }) => r.status));
  if (!shouldAlert(streak)) return;

  const apiKey = process.env.SENDGRID_API_KEY;
  const to = (process.env.OPPORTUNITY_RADAR_ALERT_TO ?? "nate@dev.co")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!apiKey || !to.length) {
    console.error(`[opportunity-radar] ${streak} failed runs in a row, but no SENDGRID_API_KEY/recipient to alert.`);
    return;
  }

  const latest = runs[0];
  const err = (latest.output as { error?: { message?: string; hint?: string; code?: string } } | null)?.error;
  const since = runs[streak - 1]?.createdAt ?? latest.createdAt;
  const runUrl = appUrl(`/runs/${latest.id}`);
  const lines = [
    `Opportunity Radar has failed ${streak} runs in a row (since ${since.toISOString().replace("T", " ").slice(0, 16)} UTC), so no opportunity emails are going out.`,
    "",
    `Latest error: ${err?.message ?? "unknown"}${err?.code ? ` (${err.code})` : ""}`,
    err?.hint ? `Hint: ${err.hint}` : "",
    "",
    `Run: ${runUrl}`,
    "Common causes: Serper credits exhausted (serper.dev dashboard), Serper key rejected, Anthropic key/credit problem.",
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "");

  sgMail.setApiKey(apiKey);
  await sgMail.send({
    to,
    from: { email: process.env.OPPORTUNITY_RADAR_FROM ?? process.env.EMAIL_FROM ?? "noreply@erp.io", name: "Opportunity Radar" },
    subject: `Opportunity Radar is failing (${streak} runs in a row)`,
    text: lines.join("\n"),
  });
}
