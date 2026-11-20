# Video pipeline — architecture

Phase A, 2026-11-20. Builds on the September engine (audit.md). Provider facts
that this design depends on are listed with their verification status in
cost-model.md § Provider facts.

## Goal

One 5–10 minute 16:9 master per weekday per enabled brand, plus 2–3 distinct
9:16 shorts each, published to YouTube, YouTube Shorts, Instagram Reels,
Facebook Reels and TikTok. Phase 1 brands are DEV.co and Digital.Marketing;
ERP.io, LLM.co, Automatic.co and Hardware.co are added later by configuration only.

Each master: at most 30 s of HeyGen avatar (the hook), ElevenLabs narration in
Nate's cloned voice throughout, and the rest as programmatic diagrams/charts,
source-article imagery, and licensed stock B-roll.

## Shape

```
          UI (/marketing/video)   API (/api/v1/video/*)   CLI (npm run video)
                     \                   |                    /
                      \                  |   (token auth)    /
                       +------- marketing-erp (Next.js) ----+
                                 |  AgentRun / VideoProject (Postgres)
                                 |  BullMQ "agent-runs"
                                 v
   video-qualifier → video-scene-planner ──[approve script]──→ video-producer
     (fast model)      (manifest v2, checkPlan)                 (budget check, enqueue)
                                                                      |
                                       BullMQ "video-renders" (same Redis)
                                                                      v
                         video-render service (separate container, Debian + ffmpeg + Chromium)
                         narration → avatar → assets → compose → QA → shorts
                                 |   R2 (all media)                    |
                                 v                                     v
                      VideoProject = RENDERED ──[approve final]──→ video-publisher
                                                                  YouTube / Meta / TikTok
                                                                  or "ready-to-post" package
```

Two human gates, both in the existing approval UI:

1. **Script approval** — before any ElevenLabs, HeyGen or render spend.
2. **Final approval** — before anything goes public. Uploads before this point are private/unlisted.

Each brand can later switch either gate to auto-approve (`VideoBrandProfile.autoApprove*`); both default off.

## Control surfaces

All three call the same server code; none of them talk to Postgres directly.

**UI** — a Video page in the dashboard: queue (candidates, grades, skips with
reasons), project detail (manifest, script, per-stage status and cost, players
for master and each short, QA report), and the two approve buttons. Brand
settings for voice, avatar, theme, CTA and auto-approval.

**API** — `/api/v1/video/*`, authenticated by a **workspace API token**
(new `ApiToken` table: hashed, scoped, revocable, last-used tracked; created
by a workspace admin in Settings). Scopes: `video:read`, `video:run`,
`video:approve`, `video:publish`. The token's workspace is the tenant; a token
can never name another workspace in the body.

| Method | Path | Does |
|---|---|---|
| POST | `/api/v1/video/projects` | Start from a `sourceUrl` (runs the qualifier, or `skipQualify`) |
| POST | `/api/v1/video/discover` | Pull candidates from the brand's sitemap/CMS, qualify the top N |
| GET | `/api/v1/video/projects?status=` | List |
| GET | `/api/v1/video/projects/:id` | Detail incl. stages, costs, asset URLs (signed), QA |
| POST | `/api/v1/video/projects/:id/approve` | `{ gate: "script" \| "final" }` |
| POST | `/api/v1/video/projects/:id/retry` | `{ stage }` — re-run a failed stage, reusing cached inputs |
| POST | `/api/v1/video/projects/:id/publish` | `{ platforms }` — only after final approval |
| GET | `/api/v1/video/costs?month=` | Estimates vs confirmed, per brand |

**CLI** — `scripts/video-cli.mjs`, a thin client over the API (no DB access,
no provider keys; just `MARKETING_API_URL` + `MARKETING_API_TOKEN`). Works from
VS Code, from Claude Code, or from cron anywhere.

```
npm run video -- discover --limit 5 [--dry-run]
npm run video -- run --source-url https://dev.co/blog/... [--no-publish]
npm run video -- status <projectId>
npm run video -- approve <projectId> --gate script|final
npm run video -- retry <projectId> --stage narration
npm run video -- publish <projectId> --platforms youtube,shorts
npm run video -- costs --month 2026-12
```

Multiple brands = one token per workspace (a `--workspace` flag selects which
stored token). Write commands are draft-by-default: nothing publishes without
`approve --gate final` having happened, whichever surface asks.

**Weekday automation** — the existing scheduler. `video-discover` gets a
schedule (`0 7 * * 1-5`) per enabled brand; it picks the best unqualified
article and starts the chain. With gates on, a person approves twice a day per
brand; with auto-approve on, it runs to publish.

## The pipeline

### 1. Discover + qualify (agent runs, this app)

- **Discover** (new): reads the brand's sitemap(s) and, where connected, the Payload CMS tenant; filters to configured path prefixes (`/blog/`, `/graphics/`); dedupes by canonical URL and content hash against `VideoProject`; ranks by recency; qualifies the top N. Domain allowlist = the brand's own hosts; `assertPublicUrl` on every fetch.
- **Qualifier** (exists): grade A/B/skip with a reason. Skips are kept and visible.

### 2. Plan (agent run, this app) — manifest v2

`video-scene-planner` gains an `AVATAR_HYBRID` path that emits **manifest v2**
(schema.md). Per segment: narration text; per scene: start/end as a share of
its segment, a `visual` that is one of

| visual.type | Rendered by | Notes |
|---|---|---|
| `avatar` | HeyGen clip | Only in the hook; Σ ≤ 30 s, enforced in code |
| `diagram` | Remotion template (`flow`, `architecture`, `comparison`, `timeline`, `checklist`, `code`) | Elements are text the model supplies; templates do layout |
| `chart` | Remotion `bar`/`line`/`stat` | **Every value needs a `sourceRef`** into the manifest's citations, or `checkPlan` rejects it |
| `source_image` | Image from the source article | Only images on the brand's own domain |
| `broll` | Stock video | Search terms + fallback; resolved at asset stage |
| `title` / `lower_third` / `quote` / `cta` | Remotion | Brand theme |

`checkPlan` grows: avatar cap, per-scene visual change (no static shot > N s),
chart values must cite, figures in diagram labels obey `forbidMoney`, short
candidates must be self-contained segments with their own hook line, total
estimated duration within 300–600 s at the voice's measured speaking rate.

Script approval happens here.

### 3. Produce (agent run, this app)

`video-producer` computes the **cost estimate** (cost-model.md) from the
approved manifest, checks it against the brand's per-video and monthly caps,
verifies the workspace has every required integration (ElevenLabs, HeyGen,
R2-rendering allowed), and only then enqueues the render job. Over budget →
`BLOCKED` with the numbers, not a silent skip.

### 4. Render (video-render service)

Separate container, separate repo directory (`services/video-render/` in this
repo so it shares types and `lib/video/*`), built from a Debian/Node image with
ffmpeg and Remotion's Chromium. Consumes `video-renders`. Talks to Postgres
(same `DATABASE_URL`) and R2. One job per project, **resumable by stage**; each
stage writes its outputs to R2 and records them before the next starts, so a
crash or retry restarts at the first incomplete stage.

| Stage | Does | Cached by |
|---|---|---|
| `narration` | ElevenLabs TTS per segment with timestamps, request-stitched for continuity; concatenated into one master track; word timings kept for captions | hash(text, voiceId, model, settings) per segment |
| `avatar` | Hook audio slice (from the master track) → HeyGen avatar lip-sync to that audio; verify duration ≤ cap, resolution, status | hash(audio slice, avatarId, model) |
| `assets` | Resolve every `broll` (Pexels video search → download → license record), fetch source images, render chart/diagram data | Asset library by provider id |
| `compose` | Remotion render of the 16:9 master from manifest + timings + assets, captions from word timings, music bed optional (licensed only) | hash(manifest, asset ids) |
| `qa` | ffprobe streams, duration 300–600 s, avatar seconds, black-frame and silence detection (ffmpeg `blackdetect`/`silencedetect`), caption bounds, required metadata present, licenses recorded | — |
| `shorts` | For each approved short candidate: recompose the same segment in a 9:16 template (not a crop of the master), captions in mobile safe zones, then QA | hash(segment, template) |
| `thumbnail` | Sharp composite: brand template + frame/still + `thumbnailText` | hash(inputs) |

The narration track is the single source of truth for timing. The avatar is
lip-synced to a slice of **that** track, never to a separately generated
voice, so the cut from avatar to B-roll is seamless. If HeyGen cannot accept
external audio for the chosen avatar model, the avatar stage fails closed with
`avatar_audio_unsupported` — it does not quietly drop to a lower model (the
brief forbids silent substitution); the brand config names the fallback
explicitly.

Concurrency: 1 job per worker at first; render time and peak RAM are recorded
per job so sizing is measured, not guessed.

### 5. Publish (agent run, this app)

After final approval, `video-publisher` writes one `PublishTarget` per
(output, platform) with platform-specific copy from the manifest, then:

| Platform | Path | Until approved/audited |
|---|---|---|
| YouTube (master) + Shorts | YouTube Data API `videos.insert` via the workspace's Google OAuth (`youtube.upload`), `status.containsSyntheticMedia` from the manifest, thumbnail, playlist. A Short is just a vertical upload ≤ 3 min; there is no flag | The private-only lock on unverified projects was reportedly lifted 2026-11-02 (verify on the first upload). Default quota is 100 uploads/day per project — enough for six brands at ~4 uploads/brand/day |
| Instagram Reels, Facebook Reels | Meta Graph API via the existing Meta integration | Behind App Review → package |
| TikTok | Content Posting API | Unaudited = private only → package |

"Package" = the rendered file (signed R2 URL), the per-platform caption,
hashtags and cover frame, shown in the UI with a copy button, and the target
marked `READY_TO_POST`. Status only becomes `PUBLISHED` when the provider
returns a post id. Publishing is idempotent on `(output, platform)`: a retry of
a target that has a `platformPostId` is refused.

## Tenancy, keys and who pays

| Cost | Whose account |
|---|---|
| Anthropic | Workspace's own key (existing BYOK) |
| ElevenLabs, HeyGen, Pexels | Workspace integration (new providers). Our brands connect our accounts. The voice and avatar IDs are per workspace, so a tenant can never render with Nate's voice/avatar |
| Render CPU + R2 storage | Ours. Gated per workspace by `allowPlatformRender`, same two-gate shape as `allowPlatformKey` (env allowlist **and** super-admin toggle) |

Voice and likeness: the ElevenLabs voice and HeyGen avatar are Nate's. They are
stored on our brand workspaces only, and `VideoBrandProfile` records who
consented to that likeness being used.

## Storage

Cloudflare R2, one bucket (`erp-marketing-video`), private. Keys
`ws/<workspaceId>/projects/<projectId>/<stage>/<file>`. Served through
short-lived signed URLs from the app (the API returns them; the UI plays them).
Lifecycle: intermediate stage outputs expire after 30 days, masters/shorts/
captions/thumbnails are kept.

## Where it runs

- marketing-erp: unchanged deployment (Coolify, push-to-main).
- video-render: a new Coolify app on a **dedicated-CPU Hetzner box**, not dev-SHARED (disk fills and CPU starvation there are documented). Size is benchmarked in Phase C on the first real renders; the starting assumption is 8 dedicated vCPU / 32 GB / 160 GB disk for 2 brands, with temp files on local disk and everything durable in R2. It reaches Postgres and Redis over the tailnet.

## Failure handling

- Every billable call carries an idempotency key derived from its cache hash; a retried job looks up the stage output before calling the provider.
- Retries: rate limits / 5xx / network only, exponential backoff; permanent faults (`UnrecoverableError`) surface immediately with a hint, as the agent worker already does.
- Dead letters: a job that exhausts retries leaves the project `FAILED` at a named stage; `retry --stage` resumes it.
- Health: `GET /health` on the render service (Redis, Postgres, R2, ffmpeg, Chromium present); the app's `/api/health/video` reports queue depth and the age of the oldest job.

## Out of scope for the first milestone

Analytics feedback loop (VideoMetric ingestion), music beds, generative-video
B-roll, product screen recordings (the September `WALKTHROUGH` format stays
available but is not extended), multi-language.
