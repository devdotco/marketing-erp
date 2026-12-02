/**
 * The Opportunity Radar email: one message per run that found something new,
 * one card per lead, each with the post link and a ready-to-send DM.
 *
 * Inline styles only — Gmail and Outlook strip <style> blocks.
 */

export interface LeadCard {
  brand: string;
  score: number;
  sourceUrl: string;
  platform: string;
  poster: string;
  posterUrl?: string;
  posterHeadline?: string;
  ageLabel: string;
  commentCount?: number;
  need: string;
  excerpt: string;
  whyFit: string;
  dmDraft: string;
  commentDraft?: string;
}

const BRAND_COLORS: Record<string, string> = {
  "DEV.co": "#0F4FE0",
  "ERP.io": "#0B7A5C",
  "SEO.co": "#7C3AED",
  "Link.Build": "#C2410C",
  "Digital.Marketing": "#0E7490",
};

export function esc(s: string | undefined | null): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function nl2br(s: string): string {
  return esc(s).replace(/\n/g, "<br>");
}

export function subjectFor(leads: LeadCard[]): string {
  const [first, ...rest] = leads;
  const need = first.need.length > 70 ? `${first.need.slice(0, 67)}…` : first.need;
  const more = rest.length ? ` (+${rest.length} more)` : "";
  return `Opportunity: ${first.poster} — ${need}${more}`;
}

function card(lead: LeadCard): string {
  const color = BRAND_COLORS[lead.brand] ?? "#09090c";
  const comments =
    lead.commentCount !== undefined
      ? ` · ${lead.commentCount} comment${lead.commentCount === 1 ? "" : "s"} so far`
      : "";
  const poster = lead.posterUrl
    ? `<a href="${esc(lead.posterUrl)}" style="color:#09090c;text-decoration:none;font-weight:700">${esc(lead.poster)}</a>`
    : `<span style="font-weight:700">${esc(lead.poster)}</span>`;

  return `
  <tr><td style="padding:0 0 20px">
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e2e4ec;border-radius:10px">
      <tr><td style="padding:22px 24px 6px">
        <span style="display:inline-block;background:${color};color:#fff;font-size:11px;font-weight:700;letter-spacing:.04em;padding:3px 8px;border-radius:4px">${esc(lead.brand)}</span>
        <span style="font-size:12px;color:#9ea1b4;margin-left:8px">Fit ${lead.score}/100 · ${esc(lead.platform)} · ${esc(lead.ageLabel)}${comments}</span>
        <h2 style="font-size:17px;line-height:1.35;color:#09090c;margin:12px 0 4px;letter-spacing:-0.01em">${esc(lead.need)}</h2>
        <p style="font-size:13px;color:#5c6070;margin:0 0 14px">${poster}${lead.posterHeadline ? ` · ${esc(lead.posterHeadline)}` : ""}</p>
        <p style="font-size:13px;color:#3d404d;line-height:1.6;margin:0 0 14px;padding-left:12px;border-left:3px solid #e2e4ec">“${nl2br(lead.excerpt)}”</p>
        <p style="font-size:13px;color:#3d404d;line-height:1.6;margin:0 0 14px"><strong>Why it fits:</strong> ${esc(lead.whyFit)}</p>
        <p style="font-size:11px;font-weight:700;color:#9ea1b4;letter-spacing:.06em;margin:0 0 6px">DRAFT DM — EDIT, THEN SEND FROM YOUR OWN ACCOUNT</p>
        <div style="font-size:14px;color:#09090c;line-height:1.6;background:#f4f4f6;border-radius:8px;padding:14px 16px;margin:0 0 ${lead.commentDraft ? "12px" : "18px"}">${nl2br(lead.dmDraft)}</div>
        ${
          lead.commentDraft
            ? `<p style="font-size:11px;font-weight:700;color:#9ea1b4;letter-spacing:.06em;margin:0 0 6px">OR A PUBLIC COMMENT</p>
        <div style="font-size:13px;color:#3d404d;line-height:1.6;background:#f9f9fb;border-radius:8px;padding:12px 16px;margin:0 0 18px">${nl2br(lead.commentDraft)}</div>`
            : ""
        }
      </td></tr>
      <tr><td style="padding:0 24px 22px">
        <a href="${esc(lead.sourceUrl)}" style="display:inline-block;padding:10px 18px;background:#09090c;color:#ffffff;text-decoration:none;border-radius:6px;font-size:13px;font-weight:600">Open the post</a>
        ${
          lead.posterUrl
            ? `<a href="${esc(lead.posterUrl)}" style="display:inline-block;padding:10px 18px;margin-left:8px;background:#ffffff;color:#09090c;border:1px solid #d5d7e0;text-decoration:none;border-radius:6px;font-size:13px;font-weight:600">View profile</a>`
            : ""
        }
      </td></tr>
    </table>
  </td></tr>`;
}

export function renderLeadsEmail({ leads, runUrl }: { leads: LeadCard[]; runUrl: string }): { html: string; text: string } {
  const count = `${leads.length} new opportunit${leads.length === 1 ? "y" : "ies"}`;

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
        <tr><td style="padding:0 4px 18px">
          <p style="font-size:12px;font-weight:700;color:#5c6070;letter-spacing:.08em;margin:0 0 6px">OPPORTUNITY RADAR</p>
          <h1 style="font-size:22px;color:#09090c;margin:0 0 8px;letter-spacing:-0.02em">${count} to reach out to</h1>
          <p style="font-size:14px;color:#5c6070;line-height:1.6;margin:0">People asking publicly for help we sell. Each has a drafted DM. Speed matters: these posts fill up with vendor replies within hours, so the first thoughtful message wins.</p>
        </td></tr>
        ${leads.map(card).join("")}
        <tr><td style="padding:4px 4px 0">
          <a href="${esc(runUrl)}" style="font-size:13px;color:#0F4FE0;text-decoration:none;font-weight:600">See this run in app.erp.io/marketing →</a>
          <p style="font-size:12px;color:#9ea1b4;line-height:1.6;margin:14px 0 0">Opportunity Radar searches public LinkedIn and Reddit posts every hour, keeps the ones where someone is asking for software, CRM/ERP, SEO, link building or digital marketing help, and drafts a reply. Nothing is ever sent for you: LinkedIn bans accounts that automate messages, so a person opens the post and sends the DM. Reply-all with “not a fit” examples and the filter gets tuned.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const text = [
    `OPPORTUNITY RADAR — ${count}`,
    "",
    ...leads.flatMap((l) => [
      `[${l.brand}] ${l.need}`,
      `${l.poster}${l.posterHeadline ? ` — ${l.posterHeadline}` : ""} · ${l.ageLabel}`,
      `Post: ${l.sourceUrl}`,
      `Why: ${l.whyFit}`,
      "Draft DM:",
      l.dmDraft,
      "",
      "----",
      "",
    ]),
    `Run: ${runUrl}`,
  ].join("\n");

  return { html, text };
}
