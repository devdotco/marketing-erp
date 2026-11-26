/**
 * Reading the article a video comes from.
 *
 * The qualifier and the scene planner both need the published piece. Nothing
 * in this app fetched an arbitrary page before, so the guards are here rather
 * than assumed: `assertPublicUrl` is the same SSRF check the rest of the app
 * uses, and the size and time caps stop one slow or enormous page stalling a
 * worker that holds a BullMQ lock.
 *
 * `extractReadableText` is pure, so the parsing half is tested without network.
 */
import { createHash } from "node:crypto";
import { assertPublicUrl } from "@/lib/integrations/public-url";

const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 15_000;

/** Tags whose contents are never prose, however they are nested. */
const DROP = /<(script|style|noscript|template|svg|nav|footer|header|form|aside)\b[^>]*>[\s\S]*?<\/\1>/gi;

/**
 * Visible text from an HTML page, with paragraph breaks preserved.
 *
 * Deliberately not a readability port: the estate's own pages are the input,
 * and for scoring and scene planning the whole visible body is better than a
 * clever extraction that guesses wrong about which div is the article.
 */
export function extractReadableText(html: string): string {
  const withoutFurniture = html.replace(DROP, " ");
  const withBreaks = withoutFurniture
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr|blockquote)\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n");
  const text = withBreaks.replace(/<[^>]+>/g, " ");
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** The handful that actually appear in body copy. Numeric forms included. */
function decodeEntities(s: string): string {
  return s
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
      const named: Record<string, string> = {
        amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
        mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘",
        ldquo: "“", rdquo: "”", pound: "£", euro: "€",
      };
      if (code.startsWith("#")) {
        const n = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
      }
      return named[code.toLowerCase()] ?? whole;
    });
}

/** The <title>, for a source title when the CMS did not supply one. */
export function extractTitle(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, " ").trim() : "";
}

export interface FetchedArticle {
  title: string;
  text: string;
  /** Characters of visible prose. A page under a few hundred is a stub, and a
   *  stub makes a bad video however good the model is. */
  length: number;
}

export async function fetchArticle(url: string): Promise<FetchedArticle> {
  await assertPublicUrl(url);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { "user-agent": "erp.io video engine (+https://app.erp.io/marketing)" },
    });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);

    const type = res.headers.get("content-type") ?? "";
    if (!/text\/html|application\/xhtml/i.test(type)) {
      throw new Error(`${url} is ${type || "an unknown type"}, not an HTML page`);
    }

    // Cap by what actually arrives, not by Content-Length, which a server may
    // omit or lie about.
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_BYTES) throw new Error(`${url} is ${buf.byteLength} bytes, past the ${MAX_BYTES} cap`);

    const html = new TextDecoder("utf-8").decode(buf);
    const text = extractReadableText(html);
    return { title: extractTitle(html), text, length: text.length };
  } finally {
    clearTimeout(timer);
  }
}

/** sha256 of an article's extracted text, whitespace-normalised so a CMS that
 *  re-renders the same words with different spacing is not "a changed article". */
export function hashText(text: string): string {
  return createHash("sha256").update(text.replace(/\s+/g, " ").trim(), "utf8").digest("hex");
}
