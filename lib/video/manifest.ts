/**
 * Manifest v2: the complete, checkable description of one AVATAR_HYBRID video.
 *
 * Everything downstream reads this and nothing else — narration is voiced from
 * `segments`, the renderer lays out `scenes`, the shorts engine cuts `shorts`,
 * the publisher posts `youtube` and each short's `copy`. So it is checked here,
 * in code, before a single billable call: a figure without a source, a fourth
 * avatar shot, a short that does not stand on its own are all cheaper to refuse
 * now than to find in a rendered 1080p file.
 *
 * Pure: no Prisma, no Anthropic, no fs. `parseManifest` coerces raw tool input
 * defensively (strict tools have still leaked malformed values in this estate),
 * and `ManifestV2Schema` validates what is stored, so a reader can trust it.
 */
import { z } from "zod";
import type { EditorialProfile } from "@/lib/content/editorial";

export const MANIFEST_VERSION = 2;

export const SEGMENT_ROLES = ["hook", "context", "explain", "apply", "cta"] as const;
export const VISUAL_TYPES = [
  "avatar",
  "diagram",
  "chart",
  "source_image",
  "broll",
  "title",
  "quote",
  "lower_third",
  "cta",
] as const;
export const DIAGRAM_TEMPLATES = ["flow", "architecture", "comparison", "timeline", "checklist", "code"] as const;
export const CHART_KINDS = ["bar", "line", "stat"] as const;

const Citation = z.object({ id: z.string().min(1), url: z.string().url(), title: z.string() });

const Segment = z.object({
  id: z.string().min(1),
  role: z.enum(SEGMENT_ROLES),
  text: z.string().min(1),
  citationIds: z.array(z.string()),
});

const Visual = z.object({
  type: z.enum(VISUAL_TYPES),
  /** diagram template, chart kind, or "" when the type has neither. */
  template: z.string(),
  title: z.string(),
  /** Diagram nodes, checklist items, or code lines. */
  nodes: z.array(z.string()),
  edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.string() })),
  /** Chart data. Every value names a citation or it is not drawn. */
  series: z.array(z.object({ label: z.string(), value: z.number(), citationId: z.string() })),
  unit: z.string(),
  /** source_image only: an image on the brand's own site. */
  imageUrl: z.string(),
  /** broll only: search queries, most specific first. */
  queries: z.array(z.string()),
  /** title/quote/lower_third/cta text, and the quote's attribution. */
  text: z.string(),
  attribution: z.string(),
});

const Scene = z.object({
  id: z.string().min(1),
  segmentId: z.string().min(1),
  /** Share of the segment's audio this scene covers, 0–1. Resolved to ms after narration. */
  from: z.number().min(0).max(1),
  to: z.number().min(0).max(1),
  visual: Visual,
  caption: z.string(),
});

const ShortCopy = z.object({
  youtubeTitle: z.string(),
  youtubeDescription: z.string(),
  instagramCaption: z.string(),
  tiktokCaption: z.string(),
  facebookCaption: z.string(),
  hashtags: z.array(z.string()),
});

const Short = z.object({
  id: z.string().min(1),
  segmentIds: z.array(z.string()).min(1),
  hook: z.string().min(1),
  copy: ShortCopy,
});

export const ManifestV2Schema = z.object({
  version: z.literal(MANIFEST_VERSION),
  format: z.literal("AVATAR_HYBRID"),
  source: z.object({ url: z.string().url(), title: z.string(), hash: z.string() }),
  citations: z.array(Citation),
  titleOptions: z.array(z.string()).min(1),
  segments: z.array(Segment).min(1),
  scenes: z.array(Scene).min(1),
  shorts: z.array(Short),
  youtube: z.object({
    description: z.string(),
    tags: z.array(z.string()),
    chapters: z.array(z.object({ segmentId: z.string(), label: z.string() })),
  }),
  thumbnailText: z.string(),
  cta: z.object({ text: z.string(), url: z.string() }),
  /** Pinned true in code. A realistic avatar requires YouTube's altered-content disclosure. */
  syntheticMedia: z.literal(true),
});

export type ManifestV2 = z.infer<typeof ManifestV2Schema>;
export type ManifestSegment = ManifestV2["segments"][number];
export type ManifestScene = ManifestV2["scenes"][number];
export type ManifestVisual = ManifestScene["visual"];
export type ManifestShort = ManifestV2["shorts"][number];

// ─── Timing estimates (before narration exists) ───────────────────────────

/** ~850 characters of narration per minute — measured speech is substituted
 *  once a brand's voice has narrated something. */
export const DEFAULT_CHARS_PER_SECOND = 850 / 60;

export function estimateSeconds(text: string, charsPerSecond = DEFAULT_CHARS_PER_SECOND): number {
  return text.trim().length / charsPerSecond;
}

export function narrationChars(m: Pick<ManifestV2, "segments">): number {
  return m.segments.reduce((n, s) => n + s.text.trim().length, 0);
}

/** Seconds of avatar on screen, from the scenes' share of their segments. */
export function avatarSeconds(m: Pick<ManifestV2, "segments" | "scenes">, charsPerSecond = DEFAULT_CHARS_PER_SECOND): number {
  const bySegment = new Map(m.segments.map((s) => [s.id, estimateSeconds(s.text, charsPerSecond)]));
  return m.scenes
    .filter((sc) => sc.visual.type === "avatar")
    .reduce((n, sc) => n + (bySegment.get(sc.segmentId) ?? 0) * Math.max(0, sc.to - sc.from), 0);
}

/** Scenes in playback order: by segment order, then position within the segment. */
function playbackOrder(m: Pick<ManifestV2, "segments" | "scenes">): ManifestScene[] {
  const order = new Map(m.segments.map((s, i) => [s.id, i]));
  return [...m.scenes]
    .filter((sc) => order.has(sc.segmentId))
    .sort((a, b) => order.get(a.segmentId)! - order.get(b.segmentId)! || a.from - b.from);
}

/**
 * Unbroken runs of avatar on screen. Two avatar scenes are one run when nothing
 * else plays between them — including across a segment boundary, which a viewer
 * cannot see.
 */
export function avatarStretches(
  m: Pick<ManifestV2, "segments" | "scenes">,
  charsPerSecond = DEFAULT_CHARS_PER_SECOND,
): Array<{ seconds: number; sceneIds: string[] }> {
  const secs = new Map(m.segments.map((s) => [s.id, estimateSeconds(s.text, charsPerSecond)]));
  const runs: Array<{ seconds: number; sceneIds: string[] }> = [];
  let current: { seconds: number; sceneIds: string[] } | null = null;
  for (const sc of playbackOrder(m)) {
    if (sc.visual.type !== "avatar") {
      current = null;
      continue;
    }
    if (!current) {
      current = { seconds: 0, sceneIds: [] };
      runs.push(current);
    }
    current.seconds += (secs.get(sc.segmentId) ?? 0) * Math.max(0, sc.to - sc.from);
    current.sceneIds.push(sc.id);
  }
  return runs;
}

/** Share of the narration not under the avatar that plays over B-roll. 1 when there is none. */
export function brollShare(m: Pick<ManifestV2, "segments" | "scenes">, charsPerSecond = DEFAULT_CHARS_PER_SECOND): number {
  const secs = new Map(m.segments.map((s) => [s.id, estimateSeconds(s.text, charsPerSecond)]));
  let off = 0;
  let broll = 0;
  for (const sc of m.scenes) {
    const d = (secs.get(sc.segmentId) ?? 0) * Math.max(0, sc.to - sc.from);
    if (sc.visual.type === "avatar") continue;
    off += d;
    if (sc.visual.type === "broll") broll += d;
  }
  return off === 0 ? 1 : broll / off;
}

// ─── The check ─────────────────────────────────────────────────────────────

export interface ManifestPolicy {
  editorial: EditorialProfile;
  /** Brands that publish no money figures (DEV.co). Checked everywhere text appears, diagrams included. */
  forbidMoney: boolean;
  allowedCtaHosts: string[];
  /** Hosts a source_image may come from: the brand's own sites. */
  sourceHosts: string[];
  requiredDisclaimer?: string;
  /** Total avatar on screen across the whole video. */
  maxAvatarSeconds: number;
  /** Longest unbroken run of avatar before the narration must cut to B-roll. */
  maxAvatarStretchSec: number;
  /** True keeps the avatar to the hook only; false lets it return later, each stretch capped. */
  avatarOnlyInHook: boolean;
  /** Share (0–1) of the narration NOT under the avatar that must play over B-roll. */
  minBrollShare: number;
  minDurationSec: number;
  maxDurationSec: number;
  /** No non-avatar scene may hold one visual longer than this. */
  maxStaticSeconds: number;
  minShorts: number;
  shortMinSec: number;
  shortMaxSec: number;
  charsPerSecond?: number;
}

export type ManifestDefectCode =
  | "no_segments"
  | "empty_narration"
  | "no_hook"
  | "unknown_citation"
  | "scene_unknown_segment"
  | "scene_bounds"
  | "segment_uncovered"
  | "avatar_over_cap"
  | "avatar_stretch_too_long"
  | "broll_share_low"
  | "avatar_outside_hook"
  | "chart_uncited"
  | "chart_empty"
  | "diagram_empty"
  | "broll_no_query"
  | "image_offsite"
  | "static_too_long"
  | "duration_out_of_range"
  | "figure_in_thumbnail"
  | "money_forbidden"
  | "banned_word"
  | "title_too_long"
  | "thumbnail_text_too_long"
  | "cta_not_allowed"
  | "missing_disclaimer"
  | "too_few_shorts"
  | "short_unknown_segment"
  | "short_length"
  | "chapter_unknown_segment";

export interface ManifestDefect {
  code: ManifestDefectCode;
  message: string;
  ref?: string;
}

/** Currency amounts: $4,000, USD 4000, 4,000 dollars, €20. */
const MONEY = /(?:[$£€]\s?\d|(?:\b(?:USD|GBP|EUR)\b\s?\d)|\b\d[\d,.]*\s?(?:dollars|pounds|euros)\b)/i;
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

function hostAllowed(url: string, hosts: string[]): boolean {
  const host = hostOf(url);
  return Boolean(host && hosts.some((h) => host === h || host.endsWith(`.${h}`)));
}

/** Every piece of text that reaches a viewer, for the money and banned-word checks. */
function viewerText(m: ManifestV2): string[] {
  const out: string[] = [...m.titleOptions, m.youtube.description, m.thumbnailText, m.cta.text];
  for (const s of m.segments) out.push(s.text);
  for (const sc of m.scenes) {
    const v = sc.visual;
    out.push(sc.caption, v.title, v.text, v.unit, ...v.nodes, ...v.edges.map((e) => e.label), ...v.series.map((p) => p.label));
  }
  for (const sh of m.shorts) {
    const c = sh.copy;
    out.push(sh.hook, c.youtubeTitle, c.youtubeDescription, c.instagramCaption, c.tiktokCaption, c.facebookCaption);
  }
  return out.filter(Boolean);
}

/**
 * Every defect in a manifest, or an empty array. All of them at once: a repair
 * round that fixes one defect per pass costs a model call per defect.
 */
export function checkManifest(m: ManifestV2, policy: ManifestPolicy): ManifestDefect[] {
  const defects: ManifestDefect[] = [];
  const push = (code: ManifestDefectCode, message: string, ref?: string) => defects.push({ code, message, ref });
  const cps = policy.charsPerSecond ?? DEFAULT_CHARS_PER_SECOND;

  if (m.segments.length === 0) push("no_segments", "The manifest has no narration segments.");
  const segments = new Map(m.segments.map((s) => [s.id, s]));
  const citations = new Set(m.citations.map((c) => c.id));

  for (const s of m.segments) {
    if (!s.text.trim()) push("empty_narration", `Segment ${s.id} says nothing.`, s.id);
    for (const c of s.citationIds) {
      if (!citations.has(c)) push("unknown_citation", `Segment ${s.id} cites "${c}", which is not in the citations list.`, s.id);
    }
  }
  if (m.segments[0] && m.segments[0].role !== "hook") push("no_hook", "The first segment must be the hook.");

  // ── Scenes cover their segments, in bounds ────────────────────────────────
  const coverage = new Map<string, Array<[number, number]>>();
  for (const sc of m.scenes) {
    const seg = segments.get(sc.segmentId);
    if (!seg) {
      push("scene_unknown_segment", `Scene ${sc.id} belongs to segment "${sc.segmentId}", which does not exist.`, sc.id);
      continue;
    }
    if (!(sc.from >= 0 && sc.to <= 1 && sc.to > sc.from)) {
      push("scene_bounds", `Scene ${sc.id} spans ${sc.from}–${sc.to}; it must be a non-empty range within 0–1.`, sc.id);
      continue;
    }
    coverage.set(sc.segmentId, [...(coverage.get(sc.segmentId) ?? []), [sc.from, sc.to]]);

    const v = sc.visual;
    const seconds = estimateSeconds(seg.text, cps) * (sc.to - sc.from);
    if (v.type !== "avatar" && seconds > policy.maxStaticSeconds) {
      push(
        "static_too_long",
        `Scene ${sc.id} holds one visual for ~${Math.round(seconds)} s; split it so nothing stays static past ${policy.maxStaticSeconds} s.`,
        sc.id,
      );
    }
    if (v.type === "avatar" && policy.avatarOnlyInHook && seg.role !== "hook") {
      push("avatar_outside_hook", `Scene ${sc.id} puts the avatar in a ${seg.role} segment; the avatar belongs only in the hook.`, sc.id);
    }
    if (v.type === "chart") {
      if (v.series.length === 0) push("chart_empty", `Scene ${sc.id} is a chart with no data.`, sc.id);
      for (const p of v.series) {
        // A number on screen with no source is the thing this estate never publishes.
        if (!citations.has(p.citationId)) {
          push("chart_uncited", `Scene ${sc.id} charts "${p.label}" without a citation that exists.`, sc.id);
        }
      }
    }
    if (v.type === "diagram" && v.nodes.length === 0) push("diagram_empty", `Scene ${sc.id} is a diagram with no nodes.`, sc.id);
    if (v.type === "broll" && v.queries.filter((q) => q.trim()).length === 0) {
      push("broll_no_query", `Scene ${sc.id} asks for B-roll without saying what to search for.`, sc.id);
    }
    if (v.type === "source_image" && !hostAllowed(v.imageUrl, policy.sourceHosts)) {
      push("image_offsite", `Scene ${sc.id} uses an image from "${v.imageUrl}", which is not one of this brand's sites.`, sc.id);
    }
  }
  for (const s of m.segments) {
    const spans = (coverage.get(s.id) ?? []).sort((a, b) => a[0] - b[0]);
    let reached = 0;
    for (const [from, to] of spans) {
      if (from > reached + 0.001) break;
      reached = Math.max(reached, to);
    }
    if (reached < 0.999) push("segment_uncovered", `Segment ${s.id} has stretches of narration with nothing on screen.`, s.id);
  }

  // ── Avatar and duration ───────────────────────────────────────────────────
  const avatar = avatarSeconds(m, cps);
  if (avatar > policy.maxAvatarSeconds) {
    push("avatar_over_cap", `The avatar is on screen for ~${Math.round(avatar)} s; the cap is ${policy.maxAvatarSeconds} s.`);
  }
  for (const stretch of avatarStretches(m, cps)) {
    if (stretch.seconds > policy.maxAvatarStretchSec) {
      push(
        "avatar_stretch_too_long",
        `The avatar runs ~${Math.round(stretch.seconds)} s unbroken (scenes ${stretch.sceneIds.join(", ")}); cut to B-roll within ${policy.maxAvatarStretchSec} s.`,
      );
    }
  }
  const share = brollShare(m, cps);
  if (share < policy.minBrollShare) {
    push(
      "broll_share_low",
      `B-roll carries ${Math.round(share * 100)}% of the narration off the avatar; at least ${Math.round(policy.minBrollShare * 100)}% should play over real footage.`,
    );
  }

  const total = narrationChars(m) / cps;
  if (total < policy.minDurationSec || total > policy.maxDurationSec) {
    push(
      "duration_out_of_range",
      `Narration runs ~${Math.round(total)} s; it must land between ${policy.minDurationSec} and ${policy.maxDurationSec} s.`,
    );
  }

  // ── Text a viewer sees ────────────────────────────────────────────────────
  if (FIGURE.test(m.thumbnailText)) push("figure_in_thumbnail", `The thumbnail states a figure: "${m.thumbnailText}".`);
  if (policy.forbidMoney) {
    const hit = viewerText(m).find((t) => MONEY.test(t));
    if (hit) push("money_forbidden", `This brand publishes no money figures, and the video says: "${hit.slice(0, 80)}".`);
  }
  const prose = viewerText(m).join("\n").toLowerCase();
  // Words on word boundaries, phrases on substring — see lib/video/plan.ts for why.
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
  for (const t of m.titleOptions) {
    if (t.length > YOUTUBE_TITLE_MAX) push("title_too_long", `"${t.slice(0, 40)}…" is ${t.length} characters; YouTube truncates past ${YOUTUBE_TITLE_MAX}.`);
  }
  if (m.thumbnailText.length > THUMBNAIL_TEXT_MAX) {
    push("thumbnail_text_too_long", `Thumbnail text is ${m.thumbnailText.length} characters; past ${THUMBNAIL_TEXT_MAX} it is unreadable at gallery size.`);
  }
  if (!hostAllowed(m.cta.url, policy.allowedCtaHosts)) {
    push("cta_not_allowed", `The CTA points at "${m.cta.url}", which is not an approved destination.`);
  }
  if (policy.requiredDisclaimer && !m.youtube.description.includes(policy.requiredDisclaimer)) {
    push("missing_disclaimer", "The description is missing this workspace's required disclaimer.");
  }

  // ── Shorts and chapters ───────────────────────────────────────────────────
  if (m.shorts.length < policy.minShorts) push("too_few_shorts", `${m.shorts.length} short(s) proposed; at least ${policy.minShorts} are required.`);
  for (const sh of m.shorts) {
    const missing = sh.segmentIds.filter((id) => !segments.has(id));
    if (missing.length > 0) {
      push("short_unknown_segment", `Short ${sh.id} uses segment(s) ${missing.join(", ")}, which do not exist.`, sh.id);
      continue;
    }
    const secs = sh.segmentIds.reduce((n, id) => n + estimateSeconds(segments.get(id)!.text, cps), 0);
    if (secs < policy.shortMinSec || secs > policy.shortMaxSec) {
      push("short_length", `Short ${sh.id} runs ~${Math.round(secs)} s; shorts must be ${policy.shortMinSec}–${policy.shortMaxSec} s.`, sh.id);
    }
  }
  for (const ch of m.youtube.chapters) {
    if (!segments.has(ch.segmentId)) push("chapter_unknown_segment", `Chapter "${ch.label}" starts at segment "${ch.segmentId}", which does not exist.`);
  }

  return defects;
}

/** Defects as a model-readable repair instruction. One round, every defect. */
export function manifestRepairInstruction(defects: ManifestDefect[], toolName: string): string {
  return [
    `The manifest was not accepted. Fix every defect below and resubmit the COMPLETE manifest through ${toolName}.`,
    ...defects.map((d) => (d.ref ? `- [${d.code}] ${d.ref}: ${d.message}` : `- [${d.code}] ${d.message}`)),
  ].join("\n");
}

// ─── Reading a manifest back off a tool call ──────────────────────────────

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
/** Tolerates a bare value where an array was asked for — a strict tool has still delivered one. */
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : v === undefined || v === null || v === "" ? [] : [v as T]);
const strs = (v: unknown): string[] => arr<unknown>(v).map(str).filter(Boolean);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], dflt: T): T => (allowed.includes(v as T) ? (v as T) : dflt);

/**
 * Coerce raw `submit_video_manifest` input into a ManifestV2, or null when
 * nothing usable arrived (treated as "not submitted yet", which earns a repair
 * round rather than an empty video). `source` and `cta` come from the caller,
 * never the model: the article being made and the brand's homepage are facts.
 */
export function parseManifest(
  input: unknown,
  ctx: { source: ManifestV2["source"]; cta: ManifestV2["cta"] },
): ManifestV2 | null {
  const raw = obj(input);

  const segments = arr<unknown>(raw.segments)
    .map((s, i) => {
      const o = obj(s);
      return {
        id: str(o.id) || `n${String(i + 1).padStart(2, "0")}`,
        role: oneOf(o.role, SEGMENT_ROLES, i === 0 ? "hook" : "explain"),
        text: str(o.text),
        citationIds: strs(o.citation_ids ?? o.citationIds),
      };
    })
    .filter((s) => s.text);
  if (segments.length === 0) return null;

  const scenes = arr<unknown>(raw.scenes)
    .map((s, i) => {
      const o = obj(s);
      const v = obj(o.visual ?? o);
      const from = num(o.from);
      const to = num(o.to);
      return {
        id: str(o.id) || `s${String(i + 1).padStart(2, "0")}`,
        segmentId: str(o.segment_id ?? o.segmentId),
        from: Number.isFinite(from) ? from : 0,
        to: Number.isFinite(to) ? to : 1,
        visual: {
          type: oneOf(v.visual_type ?? v.type, VISUAL_TYPES, "title"),
          template: str(v.template),
          title: str(v.title),
          nodes: strs(v.nodes),
          edges: arr<unknown>(v.edges).map((e) => {
            const eo = obj(e);
            return { from: str(eo.from), to: str(eo.to), label: str(eo.label) };
          }),
          series: arr<unknown>(v.series)
            .map((p) => {
              const po = obj(p);
              return { label: str(po.label), value: num(po.value), citationId: str(po.citation_id ?? po.citationId) };
            })
            .filter((p) => Number.isFinite(p.value)),
          unit: str(v.unit),
          imageUrl: str(v.image_url ?? v.imageUrl),
          queries: strs(v.queries),
          text: str(v.text),
          attribution: str(v.attribution),
        },
        caption: str(o.caption),
      };
    })
    .filter((s) => s.segmentId);
  if (scenes.length === 0) return null;

  const shorts = arr<unknown>(raw.shorts).map((s, i) => {
    const o = obj(s);
    const c = obj(o.copy ?? o);
    return {
      id: str(o.id) || `sh${i + 1}`,
      segmentIds: strs(o.segment_ids ?? o.segmentIds),
      hook: str(o.hook),
      copy: {
        youtubeTitle: str(c.youtube_title ?? c.youtubeTitle),
        youtubeDescription: str(c.youtube_description ?? c.youtubeDescription),
        instagramCaption: str(c.instagram_caption ?? c.instagramCaption),
        tiktokCaption: str(c.tiktok_caption ?? c.tiktokCaption),
        facebookCaption: str(c.facebook_caption ?? c.facebookCaption),
        hashtags: strs(c.hashtags),
      },
    };
  }).filter((s) => s.segmentIds.length > 0 && s.hook);

  const yt = obj(raw.youtube);
  const manifest: ManifestV2 = {
    version: MANIFEST_VERSION,
    format: "AVATAR_HYBRID",
    source: ctx.source,
    citations: arr<unknown>(raw.citations)
      .map((c) => {
        const o = obj(c);
        return { id: str(o.id), url: str(o.url), title: str(o.title) };
      })
      .filter((c) => c.id && /^https?:\/\//.test(c.url)),
    titleOptions: strs(raw.title_options ?? raw.titleOptions),
    segments,
    scenes,
    shorts,
    youtube: {
      description: str(yt.description ?? raw.description),
      tags: strs(yt.tags ?? raw.tags),
      chapters: arr<unknown>(yt.chapters ?? raw.chapters).map((c) => {
        const o = obj(c);
        return { segmentId: str(o.segment_id ?? o.segmentId), label: str(o.label) };
      }).filter((c) => c.segmentId && c.label),
    },
    thumbnailText: str(raw.thumbnail_text ?? raw.thumbnailText),
    cta: ctx.cta,
    // Never the model's call: it drives YouTube's altered-content disclosure.
    syntheticMedia: true,
  };
  if (manifest.titleOptions.length === 0) return null;

  // The shape is now guaranteed by construction; validate anyway so a future
  // edit to this function cannot hand a reader something the schema forbids.
  return ManifestV2Schema.safeParse(manifest).success ? manifest : null;
}
