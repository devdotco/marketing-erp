import type { AgentHandler } from "./index";
import { prisma } from "@/lib/prisma";
import { estimateCostUsd, MODELS } from "@/lib/ai/models";
import { textFrom, jsonFrom } from "@/lib/ai/extract";
import { num, resolveInputs, str } from "@/lib/agents/inputs";
import { resolveAnthropic } from "@/lib/ai/client";
import { AgentInputError } from "@/lib/ai/errors";
import { fetchArticle, hashText } from "@/lib/video/source";
import { IN_PRODUCTION } from "@/lib/video/state";
import { upsertProjectByUrl } from "@/lib/video/transition";

/**
 * Should this article become a video at all?
 *
 * The cheapest agent in the chain and the most valuable, because the failure
 * it prevents is not a bad video — it is three hundred mediocre ones. Runs on
 * MODELS.fast: this is a classification, not a piece of writing.
 *
 * It grades rather than scores out of a hundred. A number invites tuning a
 * threshold that was never meaningful; A / B / skip forces a decision, and the
 * reason is stored either way, because "why did that not become a video" is
 * the question asked most often afterwards.
 */

/** Below this, a page is a stub — a definition, a tag page, a two-line note. */
const MIN_ARTICLE_CHARS = 900;

interface Verdict {
  grade?: unknown;
  reason?: unknown;
  format?: unknown;
  demoable?: unknown;
  audience?: unknown;
}

export const videoQualifierHandler: AgentHandler = async (run, updateStatus) => {
  await updateStatus("RUNNING");

  const { workspaceId } = run.agentConfig;
  const { client } = await resolveAnthropic(workspaceId);
  const config = resolveInputs(run);

  const sourceUrl = str(config, "sourceUrl");
  if (!sourceUrl) {
    throw new AgentInputError(
      "No article URL was given.",
      "Paste the URL of a published article, or let the CMS webhook start this run for you.",
      "video_qualifier_no_source",
    );
  }
  const minGrade = str(config, "minimumGrade", "A only");

  const article = await fetchArticle(sourceUrl).catch((err: unknown) => {
    throw new AgentInputError(
      `That article could not be read: ${err instanceof Error ? err.message : String(err)}`,
      "Check the URL resolves publicly. A page behind auth or a redirect loop cannot be qualified.",
      "video_qualifier_unreadable",
    );
  });

  // A stub never makes a good video, and finding that out costs nothing here
  // but a model call later.
  if (article.length < MIN_ARTICLE_CHARS) {
    const output = {
      grade: "skip",
      reason: `The page has ${article.length} characters of prose, under the ${MIN_ARTICLE_CHARS} needed to carry a video.`,
      sourceUrl,
      sourceTitle: article.title,
    };
    await recordSkip(workspaceId, sourceUrl, article.title, String(output.reason), run.id);
    return { output, costUsd: 0 };
  }

  const [businessProfile] = await Promise.all([
    prisma.businessProfile.findFirst({ where: { workspaceId } }),
  ]);

  const brand = [
    businessProfile?.businessName ? `Business: ${businessProfile.businessName}` : "",
    businessProfile?.industry ? `Industry: ${businessProfile.industry}` : "",
    businessProfile?.targetAudience ? `Audience: ${businessProfile.targetAudience}` : "",
    businessProfile?.uniqueValueProp ? `What it does differently: ${businessProfile.uniqueValueProp}` : "",
  ].filter(Boolean).join("\n");

  const system = `You decide whether a published article is worth turning into a video. You are deliberately hard to please: most articles are not.

Grade A — the article shows something that can be DEMONSTRATED on screen: a workflow, a product doing a job, a before and after. A viewer would be better served watching than reading.
Grade B — solid explanatory content with a clear audience, but nothing to show. It can carry narration over screenshots.
skip — a definition, a listicle, a news restatement, a stub, or anything whose whole value is being skim-read and linked. Say skip freely.

Answer with JSON only. No markdown, no code fences.
{"grade":"A"|"B"|"skip","reason":"one sentence","format":"WALKTHROUGH"|"FACELESS","demoable":"what would be on screen, or empty","audience":"who this is for"}`;

  const user = `${brand ? `${brand}\n\n` : ""}ARTICLE URL: ${sourceUrl}
TITLE: ${article.title}

${article.text.slice(0, 12000)}`;

  const message = await client.messages.create({
    model: MODELS.fast,
    max_tokens: 700,
    system,
    messages: [{ role: "user", content: user }],
  });

  const costUsd = estimateCostUsd(MODELS.fast, message.usage);
  const verdict = jsonFrom<Verdict>(textFrom(message));

  // An unreadable verdict is not a pass. Treating "could not tell" as grade A
  // is how a landfill starts.
  const rawGrade = typeof verdict?.grade === "string" ? verdict.grade.trim().toUpperCase() : "";
  const grade = rawGrade === "A" || rawGrade === "B" ? rawGrade : "skip";
  const reason = typeof verdict?.reason === "string" && verdict.reason.trim()
    ? verdict.reason.trim()
    : "The qualifier did not return a readable verdict, so this was not promoted.";
  const format = verdict?.format === "FACELESS" ? "FACELESS" : "WALKTHROUGH";

  const wanted = minGrade === "A and B" ? ["A", "B"] : ["A"];
  const promoted = wanted.includes(grade);

  const output = {
    grade,
    promoted,
    reason,
    format,
    demoable: typeof verdict?.demoable === "string" ? verdict.demoable : "",
    audience: typeof verdict?.audience === "string" ? verdict.audience : "",
    sourceUrl,
    sourceTitle: article.title,
    articleChars: article.length,
  };

  if (!promoted) {
    await recordSkip(workspaceId, sourceUrl, article.title, reason, run.id, grade);
    return { output, costUsd };
  }

  // Upsert rather than create: a re-fired CMS webhook must re-use the project,
  // not make a second video of the same article. A project already in
  // production is left exactly as it is — re-grading an article must never
  // drag a rendered or published video back to the start.
  const existing = await prisma.videoProject.findUnique({
    where: { workspaceId_sourceUrl: { workspaceId, sourceUrl } },
    select: { status: true },
  });
  if (existing && IN_PRODUCTION.has(existing.status)) {
    return { output: { ...output, promoted: false, note: `Already in production (${existing.status}); left unchanged.` }, costUsd };
  }
  await upsertProjectByUrl({
    workspaceId,
    sourceUrl,
    to: "QUALIFIED",
    create: { sourceTitle: article.title, sourceHash: hashText(article.text), format, grade, runId: run.id },
    update: { sourceTitle: article.title, sourceHash: hashText(article.text), format, grade, skipReason: null, runId: run.id },
  });

  return { output, costUsd };
};

/** A skipped article is still recorded. The list of what did not become a video
 *  is the only way to notice the qualifier has become too strict. */
async function recordSkip(
  workspaceId: string,
  sourceUrl: string,
  sourceTitle: string,
  reason: string,
  runId: string,
  grade = "skip",
): Promise<void> {
  const existing = await prisma.videoProject.findUnique({
    where: { workspaceId_sourceUrl: { workspaceId, sourceUrl } },
    select: { status: true },
  });
  // A skip verdict on an article already in production is reported, not applied.
  if (existing && IN_PRODUCTION.has(existing.status)) return;
  await upsertProjectByUrl({
    workspaceId,
    sourceUrl,
    to: "SKIPPED",
    create: { sourceTitle, grade, skipReason: reason, runId },
    update: { grade, skipReason: reason, runId },
  });
}
