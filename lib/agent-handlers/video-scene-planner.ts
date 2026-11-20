import type Anthropic from "@anthropic-ai/sdk";
import type { AgentHandler } from "./index";
import { prisma } from "@/lib/prisma";
import { estimateCostUsd, MODELS } from "@/lib/ai/models";
import { toolInputFrom } from "@/lib/ai/extract";
import { resolveInputs, str } from "@/lib/agents/inputs";
import { resolveAnthropic } from "@/lib/ai/client";
import { AgentInputError } from "@/lib/ai/errors";
import { resolveProfile } from "@/lib/content/editorial";
import { fetchArticle } from "@/lib/video/source";
import { checkPlan, parsePlan, repairInstruction, type PlanPolicy, type VideoPlan } from "@/lib/video/plan";
import { SUBMIT_PLAN_TOOL, SUBMIT_PLAN_TOOL_NAME } from "@/lib/video/tool";

/**
 * The article and a walkthrough go in; a scene plan comes out.
 *
 * Stops at AWAITING_APPROVAL so a person reads the script before anything
 * renders. The compliance pass runs BEFORE that — a plan that states a money
 * figure a brand forbids never reaches a human queue, because the cheapest
 * place to refuse is before the spend, and the second cheapest is before the
 * attention.
 *
 * One repair round, carrying every defect at once. The article pipeline
 * already learned that fixing one defect per pass costs a model call per
 * defect.
 */

/** Characters of narration per video. Both TTS providers bill per character,
 *  so the cap belongs upstream of synthesis, as capScript() is for podcasts. */
const MAX_NARRATION_CHARS = 3200;

export const videoScenePlannerHandler: AgentHandler = async (run, updateStatus) => {
  await updateStatus("RUNNING");

  const { workspaceId } = run.agentConfig;
  const config = resolveInputs(run);

  const sourceUrl = str(config, "sourceUrl");
  const routeKey = str(config, "walkthroughRoute", "legal-redline");

  if (!sourceUrl) {
    throw new AgentInputError(
      "No article URL was given.",
      "Paste the URL of a published article, or run the Video Qualifier first and let it chain.",
      "video_planner_no_source",
    );
  }

  // Refuse before any tokens are spent when the route is missing — the same
  // soft, legible refusal a missing connector gets everywhere else here.
  const route = await prisma.walkthroughRoute.findFirst({
    where: { workspaceId, routeKey },
    orderBy: { version: "desc" },
  });
  if (!route) {
    throw new AgentInputError(
      `No walkthrough called "${routeKey}" is registered for this workspace.`,
      "Register the route from the module repo before planning a walkthrough video.",
      "video_planner_no_route",
    );
  }
  if (!route.lastVerifiedAt) {
    throw new AgentInputError(
      `The walkthrough "${routeKey}" has never been verified against the live UI.`,
      "Run the nightly verification once. Recording an unverified route risks a polished video of an error page.",
      "video_planner_route_unverified",
    );
  }

  const steps = Array.isArray(route.steps) ? (route.steps as Array<Record<string, unknown>>) : [];
  const stepIds = steps.map((s) => String(s.id ?? "")).filter(Boolean);

  const [article, profileRow, business] = await Promise.all([
    fetchArticle(sourceUrl).catch((err: unknown) => {
      throw new AgentInputError(
        `That article could not be read: ${err instanceof Error ? err.message : String(err)}`,
        "Check the URL resolves publicly.",
        "video_planner_unreadable",
      );
    }),
    prisma.editorialProfile.findUnique({ where: { workspaceId } }),
    prisma.businessProfile.findFirst({ where: { workspaceId } }),
  ]);

  const editorial = resolveProfile(profileRow?.preset, profileRow?.overrides);

  const policy: PlanPolicy = {
    editorial,
    routeStepIds: stepIds,
    forbidMoney: Boolean(config.forbidMoneyFigures),
    allowedCtaHosts: allowedHosts(str(config, "approvedCtaHosts"), business?.websiteUrl),
    requiredDisclaimer: str(config, "requiredDisclaimer") || undefined,
    maxNarrationChars: MAX_NARRATION_CHARS,
  };

  const { client } = await resolveAnthropic(workspaceId);

  const system = `You plan one screen-recorded product video. The recording already exists as a fixed sequence of steps; you do not choose what happens on screen, only what is said over it.

Rules that are checked in code after you answer, so getting them wrong costs a second round:
- Narrate steps in the order the route lists them. Never go back to an earlier step.
- Every stepId you name must be one of the ids given below.
- A callout is a short phrase on the frame. It must never contain a number or a percentage — a figure on screen carries no source.
- Total narration across all scenes must stay under ${MAX_NARRATION_CHARS} characters.
- The title must be at most 100 characters; thumbnail text at most 42.
- The CTA must point at one of: ${policy.allowedCtaHosts.join(", ")}.
${policy.forbidMoney ? "- This brand publishes no money figures anywhere. Not in narration, not in the title, not in the description.\n" : ""}${policy.requiredDisclaimer ? `- The description must contain, verbatim: ${policy.requiredDisclaimer}\n` : ""}
Write narration as speech, not prose: short sentences, no bullet syntax, nothing that only works on a page. Say what the viewer is watching happen. Do not narrate the interface ("now I click the button") — narrate the work ("the other side's changes get answered one at a time").

${editorial.voiceSummary}

Submit through ${SUBMIT_PLAN_TOOL_NAME}. Do not answer in prose.`;

  const stepList = steps
    .map((s) => `- ${String(s.id)}: ${String(s.describe ?? "")}`)
    .join("\n");

  const user = `BRAND: ${business?.businessName ?? "the business"}${business?.targetAudience ? `\nAUDIENCE: ${business.targetAudience}` : ""}

WALKTHROUGH: ${route.title} (${route.routeKey} v${route.version})
STEPS, in order:
${stepList}

SOURCE ARTICLE: ${sourceUrl}
TITLE: ${article.title}

${article.text.slice(0, 14000)}

Plan the video now.`;

  const messages: Anthropic.MessageParam[] = [{ role: "user", content: user }];
  let costUsd = 0;
  let plan: VideoPlan | null = null;
  let defects = [] as ReturnType<typeof checkPlan>;

  // Two attempts at most: the first, and one repair round carrying every
  // defect. A third would cost more than a human glance is worth.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const message = await client.messages.create({
      model: MODELS.standard,
      max_tokens: 4000,
      system,
      tools: [SUBMIT_PLAN_TOOL],
      tool_choice: { type: "tool", name: SUBMIT_PLAN_TOOL_NAME },
      messages,
    });
    costUsd += estimateCostUsd(MODELS.standard, message.usage);

    const candidate = parsePlan(toolInputFrom(message, SUBMIT_PLAN_TOOL_NAME), {
      routeId: route.routeKey,
      routeVersion: route.version,
    });

    if (!candidate) {
      // Well-formed but useless, or not submitted at all. Same treatment.
      messages.push({ role: "assistant", content: message.content });
      messages.push({
        role: "user",
        content: `No usable plan arrived. Call ${SUBMIT_PLAN_TOOL_NAME} now with every scene populated and narration written for each one.`,
      });
      continue;
    }

    defects = checkPlan(candidate, policy);
    plan = candidate;
    if (defects.length === 0) break;

    messages.push({ role: "assistant", content: message.content });
    messages.push({ role: "user", content: repairInstruction(defects) });
  }

  if (!plan) {
    throw new AgentInputError(
      "The planner did not return a usable video plan.",
      "Try again, or shorten the source article — a very long page can crowd out the answer.",
      "video_planner_no_plan",
    );
  }

  const output: Record<string, unknown> = {
    plan: plan as unknown as Record<string, unknown>,
    defects,
    accepted: defects.length === 0,
    route: `${route.routeKey} v${route.version}`,
    sourceUrl,
    narrationChars: plan.scenes.reduce((n, s) => n + s.narration.trim().length, 0),
  };

  // A plan that still fails compliance after its repair round does NOT go to a
  // person as something to approve. It fails, loudly, with the defects named.
  if (defects.length > 0) {
    await prisma.videoProject.updateMany({
      where: { workspaceId, sourceUrl },
      data: { status: "FAILED", plan: plan as never, skipReason: defects.map((d) => d.message).join(" "), runId: run.id },
    });
    throw new AgentInputError(
      `The plan still breaks this workspace's rules after a repair round: ${defects.map((d) => d.message).join(" ")}`,
      "Loosen the rule that is blocking it, or pick a different article — nothing was rendered and nothing was spent beyond planning.",
      "video_planner_noncompliant",
    );
  }

  await prisma.videoProject.upsert({
    where: { workspaceId_sourceUrl: { workspaceId, sourceUrl } },
    create: {
      workspaceId, sourceUrl, sourceTitle: article.title, status: "PLANNED",
      format: "WALKTHROUGH", plan: plan as never,
      routeId: route.routeKey, routeVersion: route.version, runId: run.id,
    },
    update: {
      status: "PLANNED", plan: plan as never,
      routeId: route.routeKey, routeVersion: route.version, skipReason: null, runId: run.id,
    },
  });

  await updateStatus("AWAITING_APPROVAL", output);
  return { output, costUsd };
};

/** Approved CTA destinations: what the run names, else the brand's own site. */
function allowedHosts(configured: string, websiteUrl?: string | null): string[] {
  const fromConfig = configured
    .split(/[\s,]+/)
    .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0])
    .filter(Boolean);
  if (fromConfig.length > 0) return Array.from(new Set(fromConfig));
  try {
    if (websiteUrl) return [new URL(websiteUrl).host.toLowerCase().replace(/^www\./, "")];
  } catch {
    // A malformed profile URL is not a reason to accept any destination.
  }
  return [];
}
