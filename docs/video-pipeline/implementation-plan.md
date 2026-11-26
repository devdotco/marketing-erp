# Video pipeline — implementation plan

Phase A, 2026-11-20. Branch `feat/video-production` (rebased September engine +
these docs). Each phase ends green on `tsc`, `next build`, `check:models` and
its own `npm run test:*` suite, and is a PR to `main` on its own.

Nothing billable runs until the smoke test in Phase C, which needs an explicit
go-ahead. Everything before it uses mock providers.

## Phase B — Foundation (mocks only)

1. **Migrations.** Confirm the September migrations are absent from production `_prisma_migrations`; rewrite them in place to schema.md (enum migration + table migration), or add a forward migration if they are somehow present.
2. **State machine** `lib/video/state.ts`: `assertTransition`, exhaustive test of allowed and refused transitions.
3. **Manifest v2** `lib/video/manifest.ts` (Zod) + `checkPlan` v2: avatar cap, chart values cite, visual-change cadence, `forbidMoney` on diagram labels, short candidates self-contained, duration window. Pure tests.
4. **Provider interfaces** `lib/video/providers/`: `Narrator`, `Avatar`, `StockVideo`, `Storage`, `Publisher`, each with a mock implementation that writes deterministic fixtures (sine-tone audio with fake timings, a solid-colour avatar clip, etc.).
5. **Integrations**: `ELEVENLABS`, `HEYGEN`, `PEXELS` providers in the catalog, with key verification at save time (ElevenLabs `GET /v1/user`, HeyGen `GET /v3/avatars`, Pexels a 1-result search: none of them spend).
6. **VideoBrandProfile** + settings page (voice/avatar ids, theme, CTA, caps, gates, platforms).
7. **ApiToken** + `/api/v1/video/*` routes + `scripts/video-cli.mjs` (`npm run video`). Token tests: wrong workspace, revoked, missing scope, expired.
8. **Discover agent**: sitemap + Payload discovery for the brand's hosts/prefixes, hash-based dedupe, ranking; feeds the existing qualifier.
9. **Planner v2**: `AVATAR_HYBRID` path in `video-scene-planner` emitting manifest v2; bump agent `VERSION`.
10. **Producer v2**: cost estimate → caps → integration preflight → enqueue. `BLOCKED` path tested.
11. **Video UI**: queue, project detail, stage timeline, costs, both approval gates.

Exit: from the UI, API and CLI, a DEV.co article goes discover → qualify → plan →
approve → producer, and a render job sits on `video-renders` with a correct
estimate. No provider was called.

## Phase C — Render service and real providers

1. `services/video-render/`: Dockerfile (Debian, Node 20, ffmpeg, Remotion Chromium), BullMQ consumer, stage runner with `VideoStageRun` resume, R2 client, `/health`.
2. Remotion project in `services/video-render/remotion/`: templates for title, avatar hook, B-roll with Ken Burns, diagram (flow, architecture, comparison, timeline, checklist, code), chart (bar, line, stat), lower third, citation overlay, captions, CTA end card; 16:9 and 9:16 variants; per-brand theme from `VideoBrandProfile.theme`. Fonts vendored.
3. End-to-end fixture: the mock providers render a ~60 s sample master + 1 short locally with **no network**: the CI-able proof that composition works.
4. Real adapters: ElevenLabs (segments with timestamps, stitching, per-segment cache), HeyGen (asset upload, `/v3/videos` with `audio_asset_id`, webhook + polling fallback, engine check before submit), Pexels video (search, pick by duration/orientation/resolution, download, `MediaAsset` license row).
5. **Live smoke test (needs your go)**, in order, each one gated:
   a. ElevenLabs: one 2-paragraph segment in your PVC voice, with timestamps (~$0.05).
   b. HeyGen: the same audio → Avatar V **and** Avatar IV, 10 s each (~$2). Answers the custom-audio + Avatar V question and gives a side-by-side.
   c. One full DEV.co master + 2 shorts, `--no-publish` (~$5).
6. Provision the render box (Coolify app on a dedicated-CPU Hetzner server, tailnet to Postgres/Redis). Benchmark: wall time, peak RSS, disk per job.

Exit = **Milestone 1** from the brief: one DEV.co article → sourced script →
your voice → ≤ 30 s avatar → B-roll + diagrams → 5–10 min master + 2 shorts,
all traceable to the project, stopped before publishing.

## Phase D — QA and shorts quality

1. QA stage: ffprobe stream checks, duration window, avatar seconds from the manifest **and** from the rendered timeline, `blackdetect`, `silencedetect`, caption bounds against safe zones, required metadata and licenses present. Machine report JSON + human summary on the project page. Critical failure = `QA_FAILED`, never publishable.
2. Shorts: 9:16 recomposition per candidate, hook-first, mobile caption safe zones, brand bug, per-platform copy (YouTube Shorts, Instagram, TikTok, Facebook: different lengths, hashtags, link behaviour).
3. Thumbnails (Sharp).
4. Repeat Milestone 1 for Digital.Marketing with **configuration only** (Milestone 3 in the brief). Any code change that turns out to be needed is a defect in the engine, fixed generically.

## Phase E — Publishing and automation

1. YouTube publisher (master + Shorts) via Google OAuth with `youtube.upload`; private/unlisted until final approval, synthetic-media flag, thumbnail, playlist, chapters with real timestamps. Confirm the 2026-11-02 private-lock change on the first upload.
2. Meta (IG Reels, FB Reels) and TikTok publishers behind feature checks; `READY_TO_POST` package path until App Review / TikTok audit pass. Start both reviews **now** (lead time is outside our control).
3. Publish idempotency (`platformPostId` set ⇒ refuse), per-platform retry.
4. Weekday schedules for `video-discover` on DEV.co and Digital.Marketing; gates on.
5. Monitoring: `/api/health/video` (queue depth, oldest job age, failed in 24 h), alert into the existing notification path.

Exit = **Milestone 4**: both brands on a weekday queue, two approvals a day each.

## Phase F — Scale

Enable ERP.io, LLM.co, Automatic.co, Hardware.co one at a time (profile + voice/
avatar + theme + schedule). Concurrency 2+ on the render worker if Phase C
benchmarks say a master takes > ~10 min. VideoMetric ingestion from YouTube
Analytics feeds the qualifier's ranking. Auto-approve per brand once a brand
has run clean for a month.

## Accounts and credentials to arrange (you)

| Need | For | When |
|---|---|---|
| ElevenLabs Creator+ with your Professional Voice Clone trained; API key; voice id | Narration | Before Phase C smoke test |
| HeyGen API key (**have it**, 2026-11-26, `~/tools/heygen/`); Nate's twin is HeyGen group `636fc8b4…` (labelled "Ryan Nead" in HeyGen; the groups cannot be renamed, so always go by ID) and every look supports `avatar_v` (**confirmed**). Pick the look for the hook; **wallet is $0.00, so fund it** (~$10 covers the smoke test). Optional: re-record twin training footage at 1080p+ (current source is 720p) | Avatar | Before Phase C |
| Pexels API key (ask for the raised limit later) | B-roll | Phase C |
| Remotion Company License (Automators) | Rendering | Before Phase C step 2 lands on main |
| Cloudflare R2 bucket + scoped token | Storage | Phase C |
| Hetzner dedicated-CPU server | Render worker | Phase C |
| Google OAuth: `youtube.upload` scope on the app's consent screen; DEV.co and Digital.Marketing YouTube channels | Publishing | Phase E |
| Meta App Review for `instagram_content_publish`, `pages_manage_posts` | IG/FB Reels | Start now |
| TikTok developer app + Content Posting API audit | TikTok | Start now |

## Open questions

1. Is it fine to use **Avatar IV** if V can't take ElevenLabs audio, or should the hook drop the avatar entirely in that case? (Default as designed: fail closed and ask.)
2. Should the September **WALKTHROUGH** format keep its agents visible in the UI while unused, or be hidden until product recordings exist?
3. CTA destinations per brand. Default: the source article itself, plus the brand's contact page.
