/**
 * The submit_video_manifest tool (manifest v2).
 *
 * Shaped by two lessons this estate paid for:
 *  - `strict: true`, or the schema is only a hint — tool input has arrived with
 *    arrays as bare strings and required fields missing, no error anywhere.
 *  - Strict-schema cost scales with OPTIONAL properties. A schema with optional
 *    fields on nested items was refused live as "Schema is too complex" (the
 *    Blog Writer's visuals, 2026-09-14). So every object here is flat and every
 *    field is required: a field that does not apply is sent empty ("" or []),
 *    and the visual is one flat record with a type, not a union.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { strictSchema } from "@/lib/content/article";
import { CHART_KINDS, DIAGRAM_TEMPLATES, SEGMENT_ROLES, VISUAL_TYPES } from "./manifest";

export const SUBMIT_MANIFEST_TOOL_NAME = "submit_video_manifest";

const S = { type: "string" } as const;
const SA = { type: "array", items: { type: "string" } } as const;

export const SUBMIT_MANIFEST_TOOL: Anthropic.ToolUnion = {
  name: SUBMIT_MANIFEST_TOOL_NAME,
  description:
    "Submit the complete production manifest for one video: narration segments, the scenes laid over them, citations, short-form cuts with per-platform copy, and the YouTube package.",
  strict: true,
  input_schema: strictSchema({
    type: "object",
    properties: {
      title_options: { ...SA, description: "Three YouTube titles, best first, each at most 100 characters." },
      citations: {
        type: "array",
        description: "Every source a claim or a chart value relies on. The primary article is one of them.",
        items: {
          type: "object",
          properties: { id: { ...S, description: "Short, e.g. c1." }, url: S, title: S },
          required: ["id", "url", "title"],
        },
      },
      segments: {
        type: "array",
        description: "Narration, in speaking order. The first is the hook. Each segment is one self-contained idea.",
        items: {
          type: "object",
          properties: {
            id: { ...S, description: "Short and stable, e.g. n01." },
            role: { type: "string", enum: [...SEGMENT_ROLES] },
            text: { ...S, description: "Exactly what is said. Spoken English." },
            citation_ids: { ...SA, description: "Citations this segment's claims rely on. Empty if it makes none." },
          },
          required: ["id", "role", "text", "citation_ids"],
        },
      },
      scenes: {
        type: "array",
        description: "What is on screen. Each scene covers a share (from–to, 0–1) of one segment's audio; together a segment's scenes cover 0 to 1 with no gaps.",
        items: {
          type: "object",
          properties: {
            id: S,
            segment_id: S,
            from: { type: "number" },
            to: { type: "number" },
            visual_type: { type: "string", enum: [...VISUAL_TYPES] },
            template: {
              ...S,
              description: `diagram: one of ${DIAGRAM_TEMPLATES.join(", ")}. chart: one of ${CHART_KINDS.join(", ")}. Otherwise "".`,
            },
            title: S,
            nodes: { ...SA, description: "diagram nodes / checklist items / code lines. [] otherwise." },
            edges: {
              type: "array",
              description: "diagram arrows. [] otherwise.",
              items: { type: "object", properties: { from: S, to: S, label: S }, required: ["from", "to", "label"] },
            },
            series: {
              type: "array",
              description: "chart values. Every value MUST name a citation id. [] otherwise.",
              items: {
                type: "object",
                properties: { label: S, value: { type: "number" }, citation_id: S },
                required: ["label", "value", "citation_id"],
              },
            },
            unit: S,
            image_url: { ...S, description: "source_image only: an image on the brand's own site. \"\" otherwise." },
            queries: { ...SA, description: "broll only: stock-footage searches, most specific first. [] otherwise." },
            text: { ...S, description: "title / quote / lower_third / cta text. \"\" otherwise." },
            attribution: S,
            caption: { ...S, description: "Optional on-screen caption. \"\" for none." },
          },
          required: [
            "id", "segment_id", "from", "to", "visual_type", "template", "title", "nodes", "edges",
            "series", "unit", "image_url", "queries", "text", "attribution", "caption",
          ],
        },
      },
      shorts: {
        type: "array",
        description: "Vertical cuts, each one or more consecutive segments that stand on their own.",
        items: {
          type: "object",
          properties: {
            id: S,
            segment_ids: SA,
            hook: { ...S, description: "The first line a scroller hears. Understandable with no other context." },
            youtube_title: S,
            youtube_description: S,
            instagram_caption: S,
            tiktok_caption: S,
            facebook_caption: S,
            hashtags: { ...SA, description: "Three to five, relevant, no generic filler." },
          },
          required: [
            "id", "segment_ids", "hook", "youtube_title", "youtube_description",
            "instagram_caption", "tiktok_caption", "facebook_caption", "hashtags",
          ],
        },
      },
      description: { ...S, description: "YouTube description: what the viewer learns, then the source article link." },
      tags: SA,
      chapters: {
        type: "array",
        items: { type: "object", properties: { segment_id: S, label: S }, required: ["segment_id", "label"] },
      },
      thumbnail_text: { ...S, description: "At most 42 characters. No figures." },
    },
    required: ["title_options", "citations", "segments", "scenes", "shorts", "description", "tags", "chapters", "thumbnail_text"],
  }),
} as Anthropic.ToolUnion;
