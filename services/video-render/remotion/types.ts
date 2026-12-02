export interface Visual {
  type: "avatar" | "diagram" | "chart" | "source_image" | "broll" | "title" | "quote" | "lower_third" | "cta";
  template: string;
  title: string;
  nodes: string[];
  edges: { from: string; to: string; label: string }[];
  series: { label: string; value: number; citationId: string }[];
  unit: string;
  imageUrl: string;
  queries: string[];
  text: string;
  attribution: string;
}
export interface Scene { id: string; segmentId: string; from: number; to: number; visual: Visual; caption: string }
export interface Segment { id: string; role: string; text: string; citationIds: string[] }
export interface Short { id: string; segmentIds: string[]; hook: string; copy: Record<string, unknown> }
export interface Manifest { segments: Segment[]; scenes: Scene[]; shorts: Short[]; cta: { text: string; url: string } }
export interface Timeline {
  durationMs: number;
  segments: { id: string; startMs: number; durationMs: number }[];
  words: { segmentId: string; text: string; startMs: number; endMs: number }[];
}
export interface BrollClip { file: string; durationSec: number }
export type Platform = "tiktok" | "instagram" | "facebook" | "youtube";
export interface Props {
  manifest: Manifest;
  timeline: Timeline;
  broll: Record<string, BrollClip>;
  avatarClips: Record<string, { file: string; durationSec: number }>;
  brand: { name: string; theme?: string };
  shortId?: string;
  platform?: Platform;
}
/** A scene placed on a timeline, in frames. */
export interface Placed { scene: Scene; from: number; frames: number; segStartMs: number; startMs: number; endMs: number }
