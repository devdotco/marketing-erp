/**
 * The submit_video_plan tool.
 *
 * `strict: true`, which is what makes the API actually enforce the schema —
 * without it input_schema is a hint, and this estate has watched a tool call
 * arrive with an array field serialised as a bare string and a required field
 * missing, with no error anywhere. Strict then rejects any schema that does not
 * set additionalProperties:false on every object, so the whole thing goes
 * through strictSchema() rather than being hand-annotated node by node: one
 * missed node 400s at run time, not at build time.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { strictSchema } from "@/lib/content/article";

export const SUBMIT_PLAN_TOOL_NAME = "submit_video_plan";

export const SUBMIT_PLAN_TOOL: Anthropic.ToolUnion = {
  name: SUBMIT_PLAN_TOOL_NAME,
  description:
    "Submit the complete plan for one video: every scene with its narration, and the YouTube metadata package.",
  strict: true,
  input_schema: strictSchema({
    type: "object",
    properties: {
      scenes: {
        type: "array",
        description: "In route order. A scene narrates one or more consecutive walkthrough steps.",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "Short and stable, e.g. s1." },
            stepIds: {
              type: "array",
              items: { type: "string" },
              description: "Walkthrough step ids this scene narrates, in the order the route defines them.",
            },
            narration: { type: "string", description: "What is said over these steps. Spoken English." },
            callout: {
              type: "string",
              description: "Optional short phrase composited on the frame. Never a number or a percentage.",
            },
          },
          required: ["id", "stepIds", "narration"],
        },
      },
      title: { type: "string", description: "YouTube title, at most 100 characters." },
      description: { type: "string", description: "YouTube description, opening with what the viewer will learn." },
      tags: { type: "array", items: { type: "string" } },
      thumbnailText: { type: "string", description: "At most 42 characters, readable at gallery size. No figures." },
      ctaText: { type: "string" },
      ctaUrl: { type: "string", description: "Must be an approved destination for this brand." },
    },
    required: ["scenes", "title", "description", "tags", "thumbnailText", "ctaText", "ctaUrl"],
  }),
} as Anthropic.ToolUnion;
