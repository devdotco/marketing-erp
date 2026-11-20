# Video pipeline — audit of what exists

Phase A, 2026-11-20. Read-only survey of `devdotco/marketing-erp` (the app at
app.erp.io/marketing) before building the avatar + B-roll video pipeline.

## Where this is being built, and why not dm-watcher

The brief was written for the dm-watcher repo with a Google Sheet as the
control plane. It is being built here instead:

- marketing-erp already has what the sheet was standing in for: per-workspace
  agent runs, an approval gate (`AWAITING_APPROVAL` → approve/reject), run
  history with cost, a scheduler, and a BullMQ queue.
- Brands are already workspaces here (DEV.co, Digital.Marketing, … each have
  their own), with their own editorial profile, integrations and keys.
- The Blog Writer pipeline was ported from dm-watcher into this repo already;
  video is the next consumer of the same articles.

The Google Sheet is dropped. Control is the workbench UI plus an API and a CLI
(see architecture.md). A sheet importer can be added later if wanted; nothing
here depends on one.

## What the app is

| Thing | Where | Notes |
|---|---|---|
| Runtime | Next.js 16 standalone, `node:20-alpine` | `start.sh` runs `prisma migrate deploy` (fatal on failure), then `node worker.js &`, then `next start` |
| Worker | `workers/agent-worker.ts` → `dist/worker.js` (esbuild) | BullMQ consumer for agent runs + `startScheduler()` (cron per `AgentConfig.schedule`, Redis `SET NX` slot lock) |
| DB | Postgres `erp_marketing`, Prisma 5 | Every tenant table carries `workspaceId` |
| Queue | Redis via `lib/queue.ts` | One connection, shared |
| Deploy | Coolify app `zaxbsjag9dtegroimm3mqmp9`; push to `main` deploys | |
| Tests | No runner. Each suite is an esbuild bundle run with node (`npm run test:*`) | Pure functions are tested; DB tests use a real Postgres |
| Gates | `npm run check:models` (model ids only in `lib/ai/models.ts`; no `new Anthropic(` outside the resolver) | Deploy gate |

### Agent model

`AgentConfig` (workspace × agent slug, `enabled`, `schedule`, `config`) →
`AgentRun` (`input`, `output`, `status`, `costUsd`, `parentRunId`). A handler
in `lib/agent-handlers/` returns `{ output, costUsd }`; returning while the
agent requires approval leaves the run `AWAITING_APPROVAL`. Chaining
(`chaining.ts`, and `video-chaining.ts` below) creates child runs, made
idempotent by `@@unique([parentRunId, agentConfigId])`.

Rules that every new handler must follow (each one is there because its absence
shipped a silent failure):

- Model calls go through `completeMessage()` / `createMessage()` (`lib/ai/messages.ts`) — streams, floors `max_tokens`, throws on truncation.
- Text comes out through `textFrom()` / `toolInputFrom()`, never `content[0]`.
- Inputs come from `resolveInputs(run)`, not `agentConfig.config`.
- Anthropic client from `resolveAnthropic(workspaceId)` — BYOK; no platform key unless the workspace is allowlisted in env **and** toggled by a super admin.
- Tools use `strict: true`, and tool input is still parsed defensively (`asArray`, never trust array fields).
- Output goes through `lib/agents/integrity.ts`; failures are `AgentInputError` with a hint, and permanent faults are `UnrecoverableError`.

### Integrations

`Integration` is `@@unique([workspaceId, provider])` with encrypted
credentials. Relevant providers present today: `YOUTUBE`, `META`, `CARTESIA`,
plus Google OAuth (`lib/integrations/google.ts`). **No** ElevenLabs, HeyGen,
Pexels (Pexels is a platform env key in `lib/social/pexels.ts`, photos only),
or object storage provider.

`lib/integrations/meta.ts` (Pages + Instagram) exists; its permissions are
behind Meta App Review, so today it only works for app testers.

### Media and storage

- Images: `GeneratedAsset`, bytes in Postgres `bytea` (`lib/images/store.ts`). There is **no** S3/R2 client anywhere. Video cannot live in Postgres.
- Voice: `lib/voice/` — Google Gemini TTS and Cartesia for the Podcast agent, plus a pure-JS MP3 encoder (written specifically because the image has no native binaries).
- The runtime image has no ffmpeg and no Chromium.

### Existing video-ish agents on main

`video-script`, `youtube`, `short-form`, `captions-clips` — all text only
(scripts, titles, captions). They produce no media. They stay as they are; the
new pipeline does not replace them.

### API / external triggers

- `POST /api/runs` — session-authenticated (OPERATOR+), creates a run.
- `/api/cron/*` — shared `CRON_SECRET` header, platform-wide, not tenant-scoped.
- `lib/integrations/service-assertion.ts` — outbound signed JWTs to the CRM (not inbound).

There is **no** per-workspace API token. The API/CLI requirement needs one.

## The September video engine (now committed)

Found uncommitted in the main checkout on `feat/video-engine` (written
2026-09-25, never pushed). Committed as found and rebased onto main as
`feat/video-production` (`9135fdf`). Typecheck clean; `npm run test:video`
passes.

| Piece | What it does | Keep? |
|---|---|---|
| `video-qualifier` | Fetches the article (SSRF-checked, size/time capped), refuses stubs < 900 chars, grades A/B/skip on `MODELS.fast`, records the reason | Keep as is |
| `video-scene-planner` | Strict `submit_video_plan` tool, `checkPlan()` in code (banned words, money for brands that forbid it, figures in callouts/thumbnail, CTA host allowlist, disclaimer, char budget), one repair round, stops at approval | Keep the shape; the plan schema is walkthrough-specific and gets a v2 |
| `video-producer` | Approved plan → `enqueueRender()` on queue `video-renders` (jobId = project id) | Keep as the hand-off |
| `video-chaining` | Qualifier → Planner on completion; Planner → Producer on **approval** | Keep |
| `lib/video/plan.ts` | `VideoPlan` v1, `checkPlan`, `parsePlan`, `repairInstruction` | Extend to v2 |
| Schema | `VideoProject`, `VideoAsset`, `WalkthroughRoute`, `PublishTarget`, `VideoMetric`, `Workspace.allowPlatformRender`, enum values `CLOUDFLARE_R2`, `SocialPlatform.YOUTUBE` | Revise before first apply (see schema.md) |

Its premise was different: narrate a recorded **product walkthrough**
(`WalkthroughRoute`). `VideoFormat` already reserves `FACELESS` and
`AVATAR_HYBRID`; the new work is mostly the `AVATAR_HYBRID` format and the
render/publish half that never got built.

Its two migrations (`20260925120000_*`, `20260925120100_*`) have never been on
`main`, so they cannot have been applied in production. Confirm against
`_prisma_migrations` before rewriting them in Phase B; if they are absent, they
are revised in place rather than patched by a third migration.

## Gaps against the brief

| Brief requires | Status |
|---|---|
| ElevenLabs PVC narration with timestamps | Not present |
| HeyGen avatar ≤ 30 s | Not present |
| B-roll (video), license metadata | Pexels photos only, platform key, no license record |
| Programmatic diagrams/charts | Not present |
| Rendering (Remotion/FFmpeg) | Not present; cannot run in this image |
| Object storage | Not present |
| Shorts (9:16) | Not present |
| Per-platform publish (YouTube, IG, FB, TikTok) | YouTube integration enum only; Meta OAuth behind review; TikTok absent |
| QA (ffprobe, black frames, silence, caption bounds) | Not present |
| Cost estimate before spend, budgets | Per-run `costUsd` only; no estimate, no caps |
| API + CLI trigger | No tenant API token |
| Weekday automation | Scheduler exists and works per agent |

## Things to carry forward from the estate

- Fonts: self-host. `next/font/google` broke dev.co builds; Remotion fonts must be vendored too.
- dev-SHARED runs out of disk and gets CPU-starved by heavy builds. Rendering does not go there.
- DEV.co publishes no prices anywhere. `checkPlan`'s `forbidMoney` already covers narration, titles and thumbnails, and must cover on-screen diagram labels too.
- Charts must be sourced (On-site blog rule). Every figure in a diagram needs a citation in the manifest, or it is not drawn.
- Don't let the model decide the synthetic-media disclosure (`parsePlan` already pins it to `true`).
