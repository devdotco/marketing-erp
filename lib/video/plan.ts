/**
 * The scene plan: what a video is, before anything renders it.
 *
 * Structured rather than prose for the same reason `lib/content/article.ts` is
 * — it is what makes checking possible in code. A script that says "mention the
 * $4,000 saving" is caught here, for nothing, instead of being discovered in a
 * finished 1080p file with narration burned into it.
 *
 * Pure: no Prisma, no Anthropic, no fs. The handler builds one of these from a
 * model call and then runs it past `checkPlan` before it spends a render-second.
 */
import type { EditorialProfile } from "@/lib/content/editorial";

export interface PlannedScene {
  /** Stable within the plan. */
  id: string;
  /** Which walkthrough step ids this scene narrates over, in order. Empty for
   *  a scene with no screen recording behind it (a title card, an outro). */
  stepIds: string[];
  /** What is said. Counted against the TTS character budget before synthesis,
   *  because both providers bill per character — the same discipline as
   *  capScript() in the podcast pipeline. */
  narration: string;
  /** A short phrase composited over the frame. Optional, and never a figure. */
  callout?: string;
}

export interface VideoPlan {
  /** Matches VideoFormat. v0 renders WALKTHROUGH only. */
  format: "WALKTHROUGH" | "FACELESS" | "AVATAR_HYBRID";
  /** The walkthrough this plan narrates, and the version it was written against. */
  routeId: string;
  routeVersion: number;
  scenes: PlannedScene[];
  /** YouTube metadata, written here so the whole package is approved at once. */
  title: string;
  description: string;
  tags: string[];
  /** Overlaid on the thumbnail. Short enough to read at gallery size. */
  thumbnailText: string;
  /** Where the viewer is sent, and the words that send them. */
  ctaText: string;
  ctaUrl: string;
  /** True when a synthetic voice or avatar speaks — YouTube's altered-content
   *  disclosure is set from this at upload, and it is not optional. */
  syntheticVoice: boolean;
}

export interface PlanDefect {
  /** Machine-readable so a repair round can be told precisely what to fix. */
  code:
    | "no_scenes"
    | "empty_narration"
    | "narration_too_long"
    | "unknown_step"
    | "step_out_of_order"
    | "figure_in_callout"
    | "figure_in_thumbnail"
    | "banned_word"
    | "money_forbidden"
    | "cta_not_allowed"
    | "title_too_long"
    | "thumbnail_text_too_long"
    | "missing_disclaimer";
  message: string;
  sceneId?: string;
}

/** What the plan is checked against. Everything here comes from the workspace,
 *  not from us — the same decoupling as the editorial profile. */
export interface PlanPolicy {
  editorial: EditorialProfile;
  /** Step ids the route actually defines, in route order. */
  routeStepIds: string[];
  /** True for brands that forbid figures in marketing (DEV.co, by standing
   *  instruction). Checked against narration, callouts and the thumbnail. */
  forbidMoney: boolean;
  /** Hosts a CTA may point at. A CTA to anywhere else is a defect, not a
   *  preference: a video is far harder to correct after the fact than a page. */
  allowedCtaHosts: string[];
  /** Must appear verbatim in the description when set. */
  requiredDisclaimer?: string;
  /** Per-video narration budget. Characters, because that is what TTS bills. */
  maxNarrationChars: number;
}

/** Currency amounts: $4,000, USD 4000, 4,000 dollars, €20. */
const MONEY = /(?:[$£€]\s?\d|(?:\b(?:USD|GBP|EUR)\b\s?\d)|\b\d[\d,.]*\s?(?:dollars|pounds|euros)\b)/i;
/** Any digit run of two or more, or a percentage — what "no statistics in
 *  artwork" means once it is a check rather than a sentence. */
const FIGURE = /(\b\d{2,}\b|\b\d+(\.\d+)?\s?%)/;

const YOUTUBE_TITLE_MAX = 100;
const THUMBNAIL_TEXT_MAX = 42;

function hostOf(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Every defect in a plan, or an empty array.
 *
 * Returns all of them rather than the first: a repair round that fixes one
 * defect per pass costs a model call per defect, and the article pipeline
 * already learned that lesson.
 */
export function checkPlan(plan: VideoPlan, policy: PlanPolicy): PlanDefect[] {
  const defects: PlanDefect[] = [];
  const push = (code: PlanDefect["code"], message: string, sceneId?: string) =>
    defects.push({ code, message, sceneId });

  if (plan.scenes.length === 0) push("no_scenes", "The plan has no scenes.");

  const known = new Set(policy.routeStepIds);
  const order = new Map(policy.routeStepIds.map((id, i) => [id, i]));
  let highWater = -1;

  let totalChars = 0;
  for (const scene of plan.scenes) {
    const narration = scene.narration.trim();
    if (!narration) push("empty_narration", `Scene ${scene.id} says nothing.`, scene.id);
    totalChars += narration.length;

    for (const stepId of scene.stepIds) {
      if (!known.has(stepId)) {
        push("unknown_step", `Scene ${scene.id} narrates step "${stepId}", which the route does not define.`, scene.id);
        continue;
      }
      // A plan that jumps backwards through the recording would need the
      // renderer to reorder footage, which it will not do.
      const at = order.get(stepId)!;
      if (at < highWater) {
        push("step_out_of_order", `Scene ${scene.id} goes back to step "${stepId}" after a later one.`, scene.id);
      }
      highWater = Math.max(highWater, at);
    }

    if (scene.callout && FIGURE.test(scene.callout)) {
      // A number burned into a frame carries no source, while every other
      // number this estate publishes must cite one.
      push("figure_in_callout", `Scene ${scene.id} puts a figure on screen: "${scene.callout}".`, scene.id);
    }
    if (policy.forbidMoney && MONEY.test(narration)) {
      push("money_forbidden", `Scene ${scene.id} states a money figure, which this brand does not publish.`, scene.id);
    }
  }

  if (totalChars > policy.maxNarrationChars) {
    push(
      "narration_too_long",
      `Narration is ${totalChars} characters against a budget of ${policy.maxNarrationChars}.`,
    );
  }

  const prose = [plan.title, plan.description, plan.thumbnailText, ...plan.scenes.map((s) => s.narration)]
    .join("\n")
    .toLowerCase();
  // Single banned words match on word boundaries, phrases on substring. The
  // distinction is not pedantry: "very" is banned by the default profile, and
  // a substring check refuses "Every change gets an answer" — a false refusal
  // that costs a repair round and teaches the model to avoid a word it never
  // used. Phrases are multi-word stock phrasing, where substring is right.
  for (const raw of policy.editorial.bannedWords) {
    const word = raw.trim().toLowerCase();
    if (!word) continue;
    const pattern = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (pattern.test(prose)) push("banned_word", `"${word}" is on this workspace's banned list.`);
  }
  for (const raw of policy.editorial.bannedPhrases) {
    const phrase = raw.trim().toLowerCase();
    if (phrase && prose.includes(phrase)) push("banned_word", `"${phrase}" is on this workspace's banned list.`);
  }

  if (FIGURE.test(plan.thumbnailText)) {
    push("figure_in_thumbnail", `The thumbnail states a figure: "${plan.thumbnailText}".`);
  }
  if (policy.forbidMoney && MONEY.test(`${plan.title}\n${plan.description}\n${plan.thumbnailText}`)) {
    push("money_forbidden", "The title, description or thumbnail states a money figure.");
  }
  if (plan.title.length > YOUTUBE_TITLE_MAX) {
    push("title_too_long", `The title is ${plan.title.length} characters; YouTube truncates past ${YOUTUBE_TITLE_MAX}.`);
  }
  if (plan.thumbnailText.length > THUMBNAIL_TEXT_MAX) {
    push(
      "thumbnail_text_too_long",
      `Thumbnail text is ${plan.thumbnailText.length} characters; past ${THUMBNAIL_TEXT_MAX} it is unreadable at gallery size.`,
    );
  }

  const host = hostOf(plan.ctaUrl);
  if (!host || !policy.allowedCtaHosts.some((h) => host === h || host.endsWith(`.${h}`))) {
    push("cta_not_allowed", `The CTA points at "${plan.ctaUrl}", which is not an approved destination.`);
  }

  if (policy.requiredDisclaimer && !plan.description.includes(policy.requiredDisclaimer)) {
    push("missing_disclaimer", "The description is missing this workspace's required disclaimer.");
  }

  return defects;
}

/** Total characters that will be sent to TTS. Checked before synthesis, not after. */
export function narrationChars(plan: VideoPlan): number {
  return plan.scenes.reduce((n, s) => n + s.narration.trim().length, 0);
}

// ─── Reading a plan back off a tool call ──────────────────────────────────

/**
 * Coerce raw `submit_video_plan` input into a VideoPlan.
 *
 * `strict: true` is set on the tool, and this still does not trust the
 * payload. The estate has already seen a strict-looking tool call arrive with
 * the model's own `<parameter name="x">` syntax leaking into a value, an array
 * field arriving as a bare string, and a required field missing outright — all
 * with stop_reason "tool_use" and no error anywhere. Code that assumed the
 * schema had been honoured silently discarded 15 sourced pages that time.
 *
 * So: never call an array method on tool input, tolerate a bare value where an
 * array was asked for, and return `null` for the well-formed-but-useless
 * submission rather than letting an empty video through as success.
 */
export function parsePlan(input: unknown, fallback: { routeId: string; routeVersion: number }): VideoPlan | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;

  const str = (v: unknown, dflt = ""): string => (typeof v === "string" ? v.trim() : dflt);
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : v === undefined || v === null ? [] : [v as T]);

  const scenes: PlannedScene[] = arr<Record<string, unknown>>(raw.scenes)
    .map((s, i) => {
      if (!s || typeof s !== "object") return null;
      return {
        id: str(s.id) || `s${i + 1}`,
        stepIds: arr<unknown>(s.stepIds).map((x) => str(x)).filter(Boolean),
        narration: str(s.narration),
        ...(str(s.callout) ? { callout: str(s.callout) } : {}),
      } as PlannedScene;
    })
    .filter((s): s is PlannedScene => s !== null);

  // A submission with no scene that says anything is a serialisation failure,
  // not a short video. Treat it as "not submitted yet" and run a repair round.
  if (scenes.length === 0 || scenes.every((s) => !s.narration)) return null;

  const format = raw.format === "FACELESS" || raw.format === "AVATAR_HYBRID" ? raw.format : "WALKTHROUGH";

  return {
    format,
    routeId: str(raw.routeId) || fallback.routeId,
    routeVersion: typeof raw.routeVersion === "number" ? raw.routeVersion : fallback.routeVersion,
    scenes,
    title: str(raw.title),
    description: str(raw.description),
    tags: arr<unknown>(raw.tags).map((t) => str(t)).filter(Boolean),
    thumbnailText: str(raw.thumbnailText),
    ctaText: str(raw.ctaText),
    ctaUrl: str(raw.ctaUrl),
    // Every v0 video is narrated by a synthetic voice. The model does not get
    // to decide this: it drives YouTube's altered-content disclosure.
    syntheticVoice: true,
  };
}

/** Defects as a model-readable repair instruction. One round, every defect. */
export function repairInstruction(defects: PlanDefect[]): string {
  const lines = defects.map((d) => (d.sceneId ? `- [${d.code}] scene ${d.sceneId}: ${d.message}` : `- [${d.code}] ${d.message}`));
  return [
    "The plan was not accepted. Fix every defect below and resubmit the COMPLETE plan through submit_video_plan.",
    ...lines,
  ].join("\n");
}
