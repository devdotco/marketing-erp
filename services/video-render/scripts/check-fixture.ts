/** Run a fixture manifest through the same checks the planner uses. */
import { readFileSync } from "node:fs";
import { avatarSeconds, avatarStretches, brollShare, checkManifest, ManifestV2Schema, narrationChars, DEFAULT_CHARS_PER_SECOND, type ManifestV2 } from "@/lib/video/manifest";
import { NEUTRAL_PROFILE } from "@/lib/content/editorial";

const m = JSON.parse(readFileSync(process.argv[2], "utf8")) as ManifestV2;
const schema = ManifestV2Schema.safeParse(m);
if (!schema.success) {
  console.log("SCHEMA:", JSON.stringify(schema.error.issues.slice(0, 5), null, 1));
  process.exit(1);
}
// The brand's own host (from its CTA) and money rule, so every brand's fixture checks against itself.
const brand = (m as unknown as { brand?: { forbidMoney?: boolean } }).brand;
const host = new URL(m.cta.url).host.replace(/^www\./, "");
const defects = checkManifest(m, {
  editorial: NEUTRAL_PROFILE, forbidMoney: brand?.forbidMoney ?? false, allowedCtaHosts: [host], sourceHosts: [host],
  maxAvatarSeconds: 60, maxAvatarStretchSec: 30, avatarOnlyInHook: false, minBrollShare: 0.4,
  minDurationSec: 300, maxDurationSec: 600, maxStaticSeconds: 13, minShorts: 2, shortMinSec: 15, shortMaxSec: 60,
});
console.log(`chars ${narrationChars(m)} · ~${Math.round(narrationChars(m) / DEFAULT_CHARS_PER_SECOND)} s · avatar ~${avatarSeconds(m).toFixed(1)} s in ${avatarStretches(m).length} stretch(es) · B-roll share ${(brollShare(m) * 100).toFixed(0)}%`);
console.log(defects.length ? defects.map((d) => `- [${d.code}] ${d.ref ?? ""} ${d.message}`).join("\n") : "NO DEFECTS");
process.exit(defects.length ? 1 : 0);
