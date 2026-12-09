/**
 * Local SEO / GBP, runMode "One post per run": one photo, one post, every run.
 * Meant to be scheduled (e.g. "0 15 * * 1,4" = Mon + Thu 9am US Central) so the
 * profile gets something new a couple of times a week. See gbp-publish.ts for
 * how the post and the weekly gallery photo reach Google.
 *
 * Approval: the first `autoPublishAfterApprovals` posts wait for a person.
 * After that many have been approved for this agent config, runs publish on
 * their own. 0 means every post waits. requireApproval=false publishes always.
 */
import type { AgentRun, AgentConfig } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AgentInputError } from "@/lib/ai/errors";
import { estimateCostUsd, MODELS } from "@/lib/ai/models";
import { textFrom } from "@/lib/ai/extract";
import { resolveAnthropic } from "@/lib/ai/client";
import { completeMessage } from "@/lib/ai/messages";
import { bool, lines, num, resolveInputs, str } from "@/lib/agents/inputs";
import {
  GBP_SUMMARY_MAX,
  fetchRecentPosts,
  pickPostPhoto,
  publishStagedGbpPost,
  resolveGbpTarget,
  withGbpUtm,
  type StagedGbpPost,
} from "./gbp-publish";

const ANGLES = [
  "a feature or amenity shown in the photo and why it matters day to day",
  "the neighbourhood: nearby places, commute, things to do",
  "a seasonal or timely note (weather, holidays, local happenings) tied to living here",
  "a practical tip for residents or people touring",
  "what makes the place or the team different",
  "a current offer or event — ONLY if one is listed in the facts",
];

export async function runGbpOnePost(
  run: AgentRun & { agentConfig: AgentConfig },
  updateStatus: (status: string, output?: Record<string, unknown>) => Promise<void>,
): Promise<{ output: Record<string, unknown>; costUsd: number }> {
  const workspaceId = run.agentConfig.workspaceId;
  const config = resolveInputs(run);
  const gbpLocation = str(config, "gbpLocation");
  const businessCategory = str(config, "businessCategory");
  const serviceArea = str(config, "serviceArea");
  const targetKeywords = lines(config, "targetKeywords", 25);
  const facts = str(config, "facts");
  const galleryEveryDays = num(config, "galleryEveryDays", 7, { min: 0, max: 90 });
  const autoAfter = num(config, "autoPublishAfterApprovals", 4, { min: 0, max: 100 });
  const requireApproval = bool(config, "requireApproval", true);

  // This mode publishes, so it never simulates: no connection is an error.
  const target = await resolveGbpTarget(workspaceId, gbpLocation);
  if (!target) {
    throw new AgentInputError(
      "Google Business Profile is not connected for this workspace.",
      "Connect it on the Integrations page and choose a location, then run again.",
      "integration_not_configured",
    );
  }
  const recent = await fetchRecentPosts(target, 10);
  const photo = await pickPostPhoto(workspaceId);

  const profile = await prisma.businessProfile.findFirst({ where: { workspaceId } });
  const linkUrl = str(config, "postLinkUrl") || profile?.websiteUrl || "";

  const { client } = await resolveAnthropic(workspaceId);

  const system = [
    "You write Google Business Profile posts for a local business.",
    "Write like a helpful person who works there: concrete, warm, specific. No hype, no clichés, no emojis, no hashtags.",
    "Never invent facts. Prices, specials, move-in offers, dates, events, awards and numbers may ONLY come from the facts provided. If no offer is listed, do not mention one.",
    "Do not include phone numbers or URLs in the text (the post has its own button). Use US spelling.",
    "Return ONLY JSON: {\"angle\": string, \"summary\": string}.",
  ].join("\n");

  const user = [
    profile?.businessName ? `Business: ${profile.businessName}` : "",
    businessCategory ? `Category: ${businessCategory}` : "",
    serviceArea ? `Area: ${serviceArea}` : "",
    profile?.brandVoice ? `Brand voice: ${profile.brandVoice}` : "",
    profile?.targetAudience ? `Audience: ${profile.targetAudience}` : "",
    profile?.uniqueValueProp ? `What sets them apart: ${profile.uniqueValueProp}` : "",
    facts ? `\nFacts you may use (the only source for offers, prices, dates, events):\n${facts}` : "\nNo offers or events are listed — do not mention any.",
    `\nThe post's photo shows: ${photo.caption}`,
    targetKeywords.length ? `Local search phrases to work in naturally (one or two, never stuffed): ${targetKeywords.join(", ")}` : "",
    recent.length
      ? `\nRecent posts on this profile — pick a different angle and do not reuse their openings:\n${recent
          .map((p) => `- ${(p.summary ?? "").slice(0, 200).replace(/\s+/g, " ")}`)
          .join("\n")}`
      : "",
    `\nPossible angles:\n${ANGLES.map((a) => `- ${a}`).join("\n")}`,
    "\nWrite one post of 90–180 words that fits the photo. First line should hook a local searcher. Mention the area by name once.",
  ]
    .filter(Boolean)
    .join("\n");

  const message = await completeMessage(client, {
    model: MODELS.standard,
    max_tokens: 1200,
    system,
    messages: [{ role: "user", content: user }],
  });
  const raw = textFrom(message);
  let parsed: { angle?: string; summary?: string } = {};
  try {
    parsed = JSON.parse(raw.match(/\{[\s\S]+\}/)?.[0] ?? "{}");
  } catch {
    parsed = {};
  }
  const summary = (parsed.summary ?? "").trim();
  if (!summary) throw new Error("The model did not return a post. Run the agent again.");
  if (summary.length > GBP_SUMMARY_MAX) throw new Error(`The post came back ${summary.length} characters; Google allows ${GBP_SUMMARY_MAX}. Run again.`);

  const staged: StagedGbpPost = {
    status: "staged",
    summary,
    angle: parsed.angle,
    ctaUrl: linkUrl ? withGbpUtm(linkUrl) : undefined,
    photoId: photo.id,
    photoCaption: photo.caption,
    gbpLocation: gbpLocation || `${target.accountId}/${target.locationId}`,
    galleryEveryDays,
  };

  const approvedSoFar = await prisma.agentRun.count({
    where: { agentConfigId: run.agentConfigId, status: "APPROVED", approvedBy: { not: null } },
  });
  const publishNow = !requireApproval || (autoAfter > 0 && approvedSoFar >= autoAfter);

  const output: Record<string, unknown> = {
    source: "live",
    runMode: "One post per run",
    gbpPublish: staged,
    approvalsSoFar: approvedSoFar,
    autoPublishAfterApprovals: autoAfter,
    generatedAt: new Date().toISOString(),
    workspaceId,
  };
  const costUsd = estimateCostUsd(MODELS.standard, message.usage);

  if (publishNow) {
    output.gbpPublish = await publishStagedGbpPost(workspaceId, staged);
    return { output, costUsd };
  }

  await updateStatus("AWAITING_APPROVAL", output);
  return { output, costUsd };
}
