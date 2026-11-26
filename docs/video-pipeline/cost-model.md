# Video pipeline — cost model

Phase A, 2026-11-20. Planning figures, not bills. Every figure is labelled with
how sure we are of it; the first live smoke test replaces the estimates with
metered numbers.

## Provider facts this design depends on

Researched 2026-11-20 from official docs where reachable. **V** = read on the
official page; **3P** = third-party or search snippet only; **?** = unconfirmed.

| Fact | Status | Source |
|---|---|---|
| HeyGen v3 `POST /v3/videos` lip-syncs an avatar to supplied audio (`audio_asset_id` from `POST /v3/assets`, MP3/WAV ≤ 32 MB, or `audio_url`); duration follows the audio | V | developers.heygen.com/audio-to-video |
| …and that works with `engine: "avatar_v"` specifically | **V — smoke-tested 2026-11-26**: `POST /v3/assets` (multipart `file`, WAV) → `POST /v3/videos` `{type:"avatar", avatar_id, engine:{type:"avatar_v"}, audio_asset_id, resolution:"1080p", aspect_ratio:"16:9"}` → completed in ~2m45s, duration = audio duration (6.54 s), 1920×1080 H.264/AAC, **$0.73 charged** (~$0.11/s ≈ $6.70/min). Video `be882f3f95895670d7ea804b5b03e8d5`, look `17bdbe40…` | live run |
| Nate's Digital Twin looks all list `avatar_v` in `supported_api_engines`. **Nate = HeyGen group `636fc8b4d9e5425f833dfa25f2d6023e`, which is mislabelled "Ryan Nead" in HeyGen** (10 looks, consent accepted, all 1280×720 training footage). The group labelled "Nate Nead" (`b73ddd0c90b74654a7413e4c38ccfca5`) is **Dallin Nead** and must never be used for Nate's brands | V — read from the API 2026-11-26; identities confirmed by Nate | `GET /v3/avatars/looks?group_id=` |
| HeyGen API account is wallet-billed, balance $0.00, auto-reload off. Nothing can render until it is funded | V — `GET /v3/users/me` 2026-11-26 | |
| Engines are opt-in per look; check `supported_api_engines` on `GET /v3/avatars/looks/{id}`, unsupported = 400 | V | developers.heygen.com/models |
| HeyGen Avatar V ≈ $7.20/min; Avatar IV digital twin ≈ $4.83/min; Avatar III twin ≈ $0.60/min | 3P (pricing page needs login; figures conflict across sources) | videomake.ai, sume.com |
| HeyGen: 1080p supported; `callback_url` webhooks; 10 concurrent renders on pay-as-you-go | V | developers.heygen.com |
| ElevenLabs PVC available from Creator plan up | V | elevenlabs.io/docs/capabilities/voices |
| `/v1/text-to-speech/{voice}/with-timestamps` returns character timings; `previous_request_ids` (≤ 3) stitches segments | V | elevenlabs.io/docs/api-reference |
| ElevenLabs API: $0.08 / 1K chars (v4, multilingual v2); Creator $22/mo incl. ~275K v4 chars; Pro $99/mo | V (allowances per tier partly ?) | elevenlabs.io/pricing/api |
| PVC voices work with `eleven_v4` | **?** — confirm in smoke test | |
| Remotion: free ≤ 3 people; otherwise Company License — Automators $0.01/render, **$100/mo minimum** | V | remotion.dev/docs/license/pricing |
| YouTube: unverified projects no longer forced private (2026-11-02) | V, but 18 days old — confirm on first upload | developers.google.com/youtube/v3/revision_history |
| YouTube: `videos.insert` has its own bucket, default 100/day | V | developers.google.com/youtube/v3/determine_quota_cost |
| YouTube: `status.containsSyntheticMedia`; own-voice clone narration is exempt from disclosure, a realistic avatar is not | V | revision history; support.google.com/youtube/answer/14328491 |
| TikTok: unaudited clients post SELF_ONLY (private) | V | developers.tiktok.com |
| Instagram Reels: `instagram_content_publish`, 100 API posts/24 h | V (App Review details ?) | developers.facebook.com |
| Facebook Reels: 3–90 s, 9:16, `pages_manage_posts`, 30 API posts/24 h, `is_ai_generated` flag | V | developers.facebook.com |
| Pexels video search: 200 req/h, 20K/mo default (raisable free); free commercial use, no attribution required by the license; API terms ask for a visible Pexels link | V | pexels.com/api/documentation, pexels.com/license |

## Per-video estimate (8-minute master, 30 s avatar, 2–3 shorts)

| Item | Basis | Per video |
|---|---|---|
| Narration | 8 min × ~850 chars/min ≈ 6,800 chars × $0.08/1K. Shorts reuse master narration — no extra TTS | **$0.54** |
| Avatar | 30 s Avatar V @ ~$6.70/min (metered 2026-11-26) | **$3.35** |
| Avatar (fallback) | 30 s Avatar IV @ $4.83/min (3P) | $2.42 |
| Anthropic | Qualifier (Haiku) ≈ $0.01; planner (Sonnet 5, research + one repair round) ≈ $0.40–0.80 by analogy with Blog Writer's metered $0.60–0.70 | **≈ $0.60** |
| Pexels | Free | $0 |
| Remotion | ~5 renders (master, shorts, a re-render) × $0.01 — but see the $100 monthly minimum below | $0.05 |
| R2 storage | ~0.6 GB kept per video × $0.015/GB-month; R2 has no egress fees | < $0.01 / month |
| **Variable total** | | **≈ $4.80** (Avatar V) / ≈ $3.60 (Avatar IV) |

The default `perVideoCapUsd` is $20: about four times the expected figure, so
it only trips on a runaway (repeated regenerations), not on normal variance.

## Monthly

22 publishing weekdays.

| | Phase 1: 2 brands, 44 masters | Phase 2: 6 brands, 132 masters |
|---|---|---|
| HeyGen Avatar V | $158 | $475 |
| ElevenLabs | ~300K chars → Creator ($22) + overage, or Pro ($99) | ~900K chars → Pro/Scale ($99–$299) |
| Anthropic (workspace keys) | ~$26 | ~$79 |
| Remotion Automators | $100 (minimum; ~220 renders) | $100 (~660 renders × $0.01 = $6.60, still under minimum) |
| Render server | One dedicated-CPU Hetzner box, ~$60–100 (? — check current price list when ordering) | Likely the same box; a second worker if render time > ~10 min/master (measured in Phase C) |
| R2 | < $1 growing ~$0.40/mo | < $3 growing ~$1.20/mo |
| **Total** | **≈ $370 – $480** | **≈ $860 – $1,060** |

The pasted brief's $462 for Phase 1 is in the same range. The two items it did
not carry are the Remotion license minimum and the render box.

Shorts add publishing operations, not render cost of note: 88–132 shorts per
month in Phase 1, each posted to up to 4 platforms.

## What moves the number

1. **Avatar model.** Avatar V vs IV is $158 vs $106 a month in Phase 1. The smoke test renders the same hook on both so the choice is made on output, not price.
2. **Regenerations.** Narration and avatar are cached by input hash. A re-render after a visual fix costs one Remotion render ($0.01), not another $4. Editing the script after approval invalidates only the segments that changed.
3. **Generative B-roll.** Not in the model. Stock + diagrams by design. If added later it is per-scene and budget-gated.
4. **Remotion vs plain FFmpeg.** If the company license is unwanted, the composition layer can be FFmpeg filter graphs + pre-rendered SVG frames. That works, but diagrams and animated charts get much harder. Recommendation: pay the $100.

## How costs are recorded

- Before spend: the producer writes `ESTIMATE` rows to `VideoCostEntry` and refuses if they exceed `perVideoCapUsd` or would push the month past `monthlyCapUsd` → project `BLOCKED` with the arithmetic shown.
- During: each stage writes `METERED` rows from provider-reported usage (ElevenLabs characters, HeyGen seconds, Anthropic tokens via `estimateCostUsd()`, render CPU seconds).
- Later: `INVOICED` reconciliation where the provider has a usage API. The UI and `npm run video -- costs` always show which kind a figure is.
