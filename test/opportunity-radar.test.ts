/**
 * Opportunity Radar's pure layer: URL → key/time/author, page parsing, email.
 * No network, no database.
 */
import { aliasKeys, formatAge, ownAlias, linkedinIdToDate, parsePostPage, parsePostUrl, parseRelativeDate, isLinkedInWall, linkedinEmbedUrls } from "@/lib/opportunity-radar/posts";
import { esc, renderLeadsEmail, subjectFor } from "@/lib/opportunity-radar/email";
import { failureStreak, shouldAlert } from "@/lib/opportunity-radar/streak";
import { contactFromRecord, linkedinProfileUrl } from "@/lib/opportunity-radar/contact";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

// The post that started this: shared 2026-12-02, "4h" old at ~16:00 UTC.
const shared =
  "https://www.linkedin.com/posts/ezra-allen-gould-6597724_hey-linkedin-friends-im-looking-for-someone-share-7533927019533766656-G_iE/?utm_source=social_share_send&utm_medium=ios_app";
const canonical =
  "https://www.linkedin.com/posts/ezra-allen-gould-6597724_hey-linkedin-friends-im-looking-for-someone-activity-7533927020129329152-Jbqr";

const a = parsePostUrl(shared);
const b = parsePostUrl(canonical);
check("linkedin share URL parses", a?.platform === "linkedin" && a.key === "li:7533927019533766656", a);
check("tracking params are stripped", a?.url.includes("?") === false, a?.url);
check("author slug comes from the path", a?.authorSlug === "ezra-allen-gould-6597724", a?.authorSlug);
check("activity URL parses", b?.key === "li:7533927020129329152", b);
const d = b?.postedAt;
check(
  "snowflake decodes to early December 2026",
  !!d && d.getUTCFullYear() === 2026 && d.getUTCMonth() === 11 && d.getUTCDate() <= 3,
  d?.toISOString(),
);
check("share and activity ids decode to the same moment (±5s)", !!a?.postedAt && !!d && Math.abs(a.postedAt.getTime() - d.getTime()) < 5000);

check("share and activity ids share an alias", !!a && !!b && aliasKeys(a!).includes(ownAlias(b!)!));
check(
  "feed/update URN parses",
  parsePostUrl("https://www.linkedin.com/feed/update/urn:li:activity:7533927020129329152/")?.key === "li:7533927020129329152",
);
check("profile URL is not a post", parsePostUrl("https://www.linkedin.com/in/someone") === undefined);
check("jobs URL is not a post", parsePostUrl("https://www.linkedin.com/jobs/view/123") === undefined);
check("pulse article is not a post", parsePostUrl("https://www.linkedin.com/pulse/some-article-abc") === undefined);
check("garbage URL", parsePostUrl("not a url") === undefined);
check("bad snowflake", linkedinIdToDate("123") === undefined);

const r = parsePostUrl("https://www.reddit.com/r/smallbusiness/comments/1h4abcd/looking_for_a_dev_to_build_crm/");
check("reddit thread parses", r?.platform === "reddit" && r.key === "rd:1h4abcd", r);
check("reddit subreddit page is not a thread", parsePostUrl("https://www.reddit.com/r/smallbusiness/") === undefined);

// Relative dates
const now = new Date("2026-12-02T16:00:00Z");
check("4 hours ago", parseRelativeDate("4 hours ago", now)?.toISOString() === "2026-12-02T12:00:00.000Z");
check("2 days ago", parseRelativeDate("2 days ago", now)?.toISOString() === "2026-11-30T16:00:00.000Z");
check("absolute date", parseRelativeDate("Nov 29, 2026", now)?.getUTCDate() === 29 || parseRelativeDate("Nov 29, 2026", now)?.getDate() === 29);
check("unparseable date", parseRelativeDate("sometime", now) === undefined);
check("formatAge hours", formatAge(4.2) === "4h ago");
check("formatAge days", formatAge(72) === "3 days ago");

// Page parsing: JSON-LD first
const ldPage = `<html><head>
<meta property="og:title" content="Ezra Allen Gould on LinkedIn: Hey LinkedIn friends! I&#39;m looking for someone">
<script type="application/ld+json">{"@context":"http://schema.org","@type":"SocialMediaPosting","articleBody":"Hey LinkedIn friends! I&#39;m looking for someone to build a custom CRM: quotes, invoicing, client communication and inventory. DM me!","author":{"@type":"Person","name":"Ezra Allen Gould","url":"https://www.linkedin.com/in/ezra-allen-gould-6597724"},"datePublished":"2026-12-02T12:01:00.000Z","commentCount":13}</script>
</head></html>`;
const p = parsePostPage(ldPage);
check("ld+json body", p.text?.startsWith("Hey LinkedIn friends! I'm looking") === true, p.text);
check("ld+json author", p.author === "Ezra Allen Gould" && p.authorUrl?.includes("/in/ezra") === true, p);
check("ld+json comment count", p.commentCount === 13, p.commentCount);

// og: fallback
const ogPage = `<meta property="og:title" content="Jane Doe on LinkedIn: Need an app built"><meta property="og:description" content="Need an app built for my bakery &amp; cafe. Who do you recommend?">`;
const o = parsePostPage(ogPage);
check("og fallback author", o.author === "Jane Doe", o);
check("og fallback text decodes entities", o.text === "Need an app built for my bakery & cafe. Who do you recommend?", o.text);

// Email
check("esc", esc(`<a href="x">&</a>`) === "&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
const lead = {
  brand: "ERP.io",
  score: 88,
  sourceUrl: canonical,
  platform: "LinkedIn",
  poster: "Ezra Allen Gould",
  posterUrl: "https://www.linkedin.com/in/ezra-allen-gould-6597724",
  ageLabel: "4h ago",
  commentCount: 13,
  need: "Custom CRM covering quotes, invoicing, client messaging and inventory",
  excerpt: "Hey LinkedIn friends! <script>",
  whyFit: "Every module named exists in ERP.io today.",
  dmDraft: "Hi Ezra,\nSaw your post.",
};
const { html, text } = renderLeadsEmail({ leads: [lead], runUrl: "https://app.erp.io/marketing/runs/abc" });
check("email escapes post text", html.includes("&lt;script&gt;") && !html.includes("<script>"));
check("email links the post", html.includes(canonical));
check("email links the run", html.includes("https://app.erp.io/marketing/runs/abc"));
check("email keeps DM line breaks", html.includes("Hi Ezra,<br>Saw your post."));
check("text part has the post URL", text.includes(canonical));
check("subject names the poster", subjectFor([lead]).startsWith("Opportunity: Ezra Allen Gould — Custom CRM"), subjectFor([lead]));
check("subject counts extras", subjectFor([lead, lead]).endsWith("(+1 more)"));

// Contact lookup (LeadOcean record → contact block)
check("profile URL normalised", linkedinProfileUrl("https://linkedin.com/in/robert-campbell-b8004125/?utm=x") === "https://www.linkedin.com/in/robert-campbell-b8004125");
check("post URL is not a profile", linkedinProfileUrl(canonical) === undefined);
check("reddit is not a profile", linkedinProfileUrl("https://www.reddit.com/user/someone") === undefined);
const contact = contactFromRecord({
  profile_data: { profile_address: { city: "Houston", state: "TX", country_code: "US" } },
  contact_data: {
    contact_current_experiences: [{ company_name: "Acme", job_title: "Founder" }],
    contact_emails: [
      { email: "rob@acme.com", type: "work", status: "verified" },
      { email: "bad@acme.com", type: "work", status: "invalid" },
      { email: "rob@gmail.com", type: "personal", status: "untested" },
    ],
    contact_phones: [{ phone: "+18325550100", dnc: true }],
  },
});
check("invalid emails dropped", contact?.emails.map((e) => e.email).join() === "rob@acme.com,rob@gmail.com", contact);
check("dnc carried", contact?.phones[0]?.doNotCall === true);
check("no emails or phones = no contact", contactFromRecord({ contact_data: { contact_emails: [], contact_phones: [] } }) === undefined);
const withContact = renderLeadsEmail({ leads: [{ ...lead, contact }], runUrl: "https://x" });
check("email shows contact email", withContact.html.includes("mailto:rob@acme.com") && withContact.html.includes("work, verified"));
check("email formats US phone", withContact.html.includes("(832) 555-0100") && withContact.html.includes("Do Not Call"));
check("text part has contact", withContact.text.includes("Email: rob@acme.com (work, verified)") && withContact.text.includes("Phone: (832) 555-0100"));
check("checked but nothing on file says so", renderLeadsEmail({ leads: [{ ...lead, contactChecked: true }], runUrl: "x" }).html.includes("No email or phone on file"));
check("not checked shows no contact block", !html.includes("CONTACT DETAILS") && !html.includes("No email or phone"));

// ── LinkedIn login wall + embed fallback (markup trimmed from real responses, 2026-12-19) ──
const wallHtml = `<html><head><title>Sign Up | LinkedIn</title><meta property="og:description" content="500 million+ members | Manage your professional identity. Build and engage with your professional network. Access knowledge, insights and opportunities."></head><body></body></html>`;
const wall = parsePostPage(wallHtml);
check("wall description is not read as the post", wall.text === undefined, wall.text);
check("signup redirect is a wall", isLinkedInWall("https://www.linkedin.com/signup/cold-join?session_redirect=x", { text: "anything" }));
check("200 with no post text is a wall", isLinkedInWall("https://www.linkedin.com/posts/x-activity-7539386434605121536-eqU3", wall));
check("a readable post page is not a wall", !isLinkedInWall("https://www.linkedin.com/posts/x", { text: "Looking for a dev shop" }));
const embedHtml = `<html><head><meta property="og:title" content="Seeking Marketing Agency for Startup | Robert Campbell posted on the topic | LinkedIn"><meta property="og:description" content="Thanks everyone, the response has been overwhelming."></head><body>
<div data-test-id="main-feed-activity-embed-card__entity-lockup"><a href="https://www.linkedin.com/in/robert-campbell-b8004125?trk=public_post_embed_feed-actor-image" data-tracking-control-name="public_post_embed_feed-actor-image"></a>
<a class="text-sm" href="https://www.linkedin.com/in/robert-campbell-b8004125?trk=public_post_embed_feed-actor-name" target="_blank" data-tracking-control-name="public_post_embed_feed-actor-name" aria-label="View profile for Robert Campbell"> Robert Campbell </a></div>
<p class="attributed-text-segment-list__content" dir="ltr" data-test-id="main-feed-activity-embed-card__commentary">Thanks everyone, the response has been overwhelming.

Does anyone know of a good marketing agency that works startups? We need someone to do the marketing strategy &amp; ad campaigns.</p></body></html>`;
const emb = parsePostPage(embedHtml);
check("embed: author from og:title", emb.author === "Robert Campbell", emb.author);
check("embed: full text from the commentary block", !!emb.text?.includes("good marketing agency that works startups") && emb.text.includes("strategy & ad"), emb.text);
check("embed: profile URL from the actor link", emb.authorUrl === "https://www.linkedin.com/in/robert-campbell-b8004125", emb.authorUrl);
const eu = linkedinEmbedUrls("https://www.linkedin.com/posts/robert-campbell-b8004125_does-anyone-activity-7538783434865926144-dj7z");
check("embed URLs try the URL's own type first", eu[0] === "https://www.linkedin.com/embed/feed/update/urn:li:activity:7538783434865926144" && eu.length === 3, eu);
check("embed URLs for a share id start with share", linkedinEmbedUrls("https://www.linkedin.com/posts/x_y-share-7533927019533766656-abc")[0].endsWith("urn:li:share:7533927019533766656"));
check("no id, no embed", linkedinEmbedUrls("https://www.linkedin.com/in/someone").length === 0);
const unv = renderLeadsEmail({ leads: [{ ...lead, unverified: true }], runUrl: "x" });
check("unverified lead is flagged in the email", unv.html.includes("Google snippet only") && unv.text.includes("LinkedIn hid the post"));
check("verified lead has no flag", !html.includes("Google snippet only"));

check("streak counts consecutive failures", failureStreak(["FAILED", "RUNNING", "FAILED", "COMPLETED", "FAILED"]) === 2);
check("streak is 0 after a success", failureStreak(["COMPLETED", "FAILED", "FAILED"]) === 0);
check("no alert under 3", !shouldAlert(1) && !shouldAlert(2));
check("alert at 3", shouldAlert(3));
check("no repeat at 4..10", [4, 5, 6, 7, 8, 9, 10].every((n) => !shouldAlert(n)));
check("daily repeat at 11", shouldAlert(11));

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall opportunity-radar checks passed");
