# Video pipeline — schema

Phase A, 2026-11-20. Proposed; nothing here is migrated yet.

The September migrations (`20260925120000_video_engine_enum_values`,
`20260925120100_video_engine`) have never been on `main`. If
`_prisma_migrations` in production confirms they were never applied, they are
**rewritten in place** to the shape below (one clean migration pair) instead of
being patched by a third. Enum additions stay in their own migration, because
Postgres refuses to use an enum value in the transaction that adds it.

## Enums

```prisma
enum IntegrationProvider { … ELEVENLABS HEYGEN PEXELS }        // + CLOUDFLARE_R2 dropped: R2 is platform infra, not a tenant integration

enum SocialPlatform { LINKEDIN TWITTER_X YOUTUBE INSTAGRAM FACEBOOK TIKTOK }

enum VideoFormat { WALKTHROUGH FACELESS AVATAR_HYBRID }        // unchanged

enum VideoStatus {
  DISCOVERED         // candidate found, not yet graded
  QUALIFIED          // graded A/B
  SKIPPED            // graded skip, reason kept
  PLANNING
  AWAITING_SCRIPT_APPROVAL
  APPROVED           // script approved, not yet produced
  BLOCKED            // budget cap or missing integration; reason in blockedReason
  RENDERING          // render job owns it; see currentStage
  RENDERED           // master + shorts + thumbnail exist and passed QA
  QA_FAILED
  AWAITING_FINAL_APPROVAL
  PUBLISHING
  PUBLISHED          // every target PUBLISHED or READY_TO_POST
  FAILED
}

enum VideoStage { NARRATION AVATAR ASSETS COMPOSE QA SHORTS THUMBNAIL }

enum VideoAssetKind { MASTER SHORT THUMBNAIL CAPTIONS NARRATION AVATAR_CLIP STAGE_OUTPUT }

enum PublishStatus { PENDING UPLOADING PUBLISHED READY_TO_POST PUBLISH_BLOCKED FAILED }
```

Transitions are validated in one function (`lib/video/state.ts`,
`assertTransition(from, to)`), tested exhaustively; nothing writes `status`
without it.

## Models

### VideoProject (revised)

```prisma
model VideoProject {
  id              String       @id @default(cuid())
  workspaceId     String
  sourceUrl       String       // canonical
  sourceTitle     String
  sourceHash      String       // sha256 of extracted text; a changed article is a new candidate only if regeneration is asked for
  status          VideoStatus  @default(DISCOVERED)
  currentStage    VideoStage?
  format          VideoFormat  @default(AVATAR_HYBRID)
  grade           String?
  skipReason      String?
  blockedReason   String?
  manifest        Json?        // manifest v2 (versioned inside: { version: 2, … })
  manifestVersion Int?
  scheduledFor    DateTime?    // intended publish date
  estimatedCostUsd Decimal?    @db.Decimal(10, 4)
  actualCostUsd    Decimal     @default(0) @db.Decimal(10, 4)
  avatarSeconds   Decimal?     @db.Decimal(6, 2)
  durationSec     Int?
  scriptApprovedBy String?
  scriptApprovedAt DateTime?
  finalApprovedBy  String?
  finalApprovedAt  DateTime?
  lastError       Json?        // { stage, code, message, hint, retryable }
  runId           String?      // the run that last moved it
  routeId         String?      // WALKTHROUGH format only
  routeVersion    Int?
  assets          VideoAsset[]
  shorts          VideoShort[]
  targets         PublishTarget[]
  costs           VideoCostEntry[]
  stageRuns       VideoStageRun[]
  metrics         VideoMetric[]
  createdAt       DateTime     @default(now())
  updatedAt       DateTime     @updatedAt

  @@unique([workspaceId, sourceUrl])
  @@index([workspaceId, status])
}
```

### VideoStageRun — one row per stage attempt

The render worker's resumability and the per-stage timeline in the UI.

```prisma
model VideoStageRun {
  id             String     @id @default(cuid())
  workspaceId    String
  videoProjectId String
  stage          VideoStage
  attempt        Int
  status         String     // RUNNING | DONE | FAILED
  cacheKey       String     // hash of the stage's inputs
  outputKeys     String[]   // R2 keys written
  error          Json?
  wallMs         Int?
  peakRssMb      Int?
  startedAt      DateTime   @default(now())
  finishedAt     DateTime?
  @@unique([videoProjectId, stage, attempt])
  @@index([workspaceId, cacheKey])
}
```

### VideoSegment — narration per segment (cache unit for ElevenLabs)

```prisma
model VideoSegment {
  id             String   @id @default(cuid())
  workspaceId    String
  videoProjectId String
  segmentId      String   // from the manifest, e.g. n03
  ordinal        Int
  text           String
  textHash       String   // hash(text, voiceId, modelId, settings)
  audioKey       String?  // R2
  durationMs     Int?
  characters     Int?
  alignment      Json?    // character/word timings from ElevenLabs
  providerRequestId String?
  @@unique([videoProjectId, segmentId])
  @@index([workspaceId, textHash])
}
```

### VideoAsset (revised) and MediaAsset (library)

`VideoAsset` is an output or intermediate of one project (kind, R2 key, bytes,
checksum, duration, width, height). The `@@unique([videoProjectId, kind])` from
September is dropped (a project has several shorts).

`MediaAsset` is the reusable, licensed input library, per workspace:

```prisma
model MediaAsset {
  id           String   @id @default(cuid())
  workspaceId  String
  provider     String   // pexels | source_article | brand | heygen
  providerId   String?  // e.g. Pexels video id
  sourceUrl    String
  objectKey    String   // R2
  mimeType     String
  width        Int?
  height       Int?
  durationMs   Int?
  license      String   // e.g. "Pexels License"
  licenseUrl   String?
  attribution  String?
  downloadedAt DateTime @default(now())
  useCount     Int      @default(0)
  @@unique([workspaceId, provider, providerId])
}
```

### VideoShort

```prisma
model VideoShort {
  id             String   @id @default(cuid())
  workspaceId    String
  videoProjectId String
  ordinal        Int
  segmentIds     String[]
  hook           String
  durationSec    Int?
  objectKey      String?  // R2, 9:16
  qa             Json?
  copy           Json     // per-platform title/caption/hashtags
  @@unique([videoProjectId, ordinal])
}
```

### PublishTarget (revised)

```prisma
model PublishTarget {
  id             String         @id @default(cuid())
  workspaceId    String
  videoProjectId String
  videoShortId   String?        // null = the master
  platform       SocialPlatform
  copy           Json
  status         PublishStatus  @default(PENDING)
  blockedReason  String?        // youtube_unaudited | meta_app_review | tiktok_unaudited | …
  platformPostId String?        // set ⇒ never re-published
  platformUrl    String?
  publishedAt    DateTime?
  errorMessage   String?
  @@unique([videoProjectId, videoShortId, platform])
}
```

Note Postgres treats `NULL` as distinct in a unique index, so the master's
uniqueness (`videoShortId = null`) is enforced with a partial unique index added
in raw SQL in the migration.

### VideoCostEntry — the ledger

```prisma
model VideoCostEntry {
  id             String   @id @default(cuid())
  workspaceId    String
  videoProjectId String
  provider       String   // anthropic | elevenlabs | heygen | pexels | render | storage
  stage          String
  units          Decimal  @db.Decimal(14, 4)
  unit           String   // characters | seconds | tokens | cpu_seconds | gb_month
  amountUsd      Decimal  @db.Decimal(10, 4)
  kind           String   // ESTIMATE | METERED | INVOICED
  providerRef    String?
  createdAt      DateTime @default(now())
  @@index([workspaceId, createdAt])
}
```

`METERED` = computed from provider-reported usage at our configured rate;
`INVOICED` = reconciled against a provider invoice/usage API. The UI and the
`costs` command always label which.

### VideoBrandProfile — per workspace

```prisma
model VideoBrandProfile {
  workspaceId          String   @id
  enabled              Boolean  @default(false)
  sourceHosts          String[] // e.g. ["dev.co"]
  sourcePathPrefixes   String[] // ["/blog/", "/graphics/"]
  elevenVoiceId        String?
  elevenModelId        String?
  voiceSettings        Json?
  heygenAvatarGroupId  String?  // the person; a look outside this group is refused at render
  heygenAvatarId       String?  // the look
  heygenAvatarModel    String?  // e.g. avatar_v; no implicit fallback
  heygenFallbackModel  String?  // explicit, or null = fail closed
  likenessConsentBy    String?  // whose likeness this is, recorded by name, never inferred from the HeyGen label
  likenessConsentAt    DateTime?
  theme                Json     // colors, font files (R2 keys), logo keys, lower-third style
  ctaText              String?
  ctaUrl               String?
  allowedCtaHosts      String[]
  targetDurationSec    Int      @default(480)
  maxAvatarSeconds     Int      @default(30)
  shortsPerVideo       Int      @default(2)
  perVideoCapUsd       Decimal  @default(20) @db.Decimal(10, 2)
  monthlyCapUsd        Decimal  @default(400) @db.Decimal(10, 2)
  autoApproveScript    Boolean  @default(false)
  autoApproveFinal     Boolean  @default(false)
  platformsEnabled     SocialPlatform[]
  youtubeChannelId     String?
  youtubePlaylistId    String?
  updatedAt            DateTime @updatedAt
}
```

Enabling a brand is `enabled = true` plus a schedule on its `video-discover`
config. No code per brand.

### ApiToken — API/CLI access

```prisma
model ApiToken {
  id          String    @id @default(cuid())
  workspaceId String
  name        String
  prefix      String    // first 8 chars, shown in UI
  hash        String    @unique  // sha256 of the full token
  scopes      String[]
  createdBy   String
  lastUsedAt  DateTime?
  revokedAt   DateTime?
  expiresAt   DateTime?
  createdAt   DateTime  @default(now())
  @@index([workspaceId])
}
```

### Unchanged from September

`WalkthroughRoute` (WALKTHROUGH format) and `VideoMetric` (analytics, later).
`Workspace.allowPlatformRender` stays.

`test/tenancy`-style reflection: every new model carries `workspaceId`.

## Manifest v2

Stored on `VideoProject.manifest`, validated with Zod on write and on read
(`lib/video/manifest.ts`). `version` is mandatory; readers switch on it so a v3
never breaks a rendered v2 job.

```ts
{
  version: 2,
  format: "AVATAR_HYBRID",
  brand: { workspaceId, name },
  source: { url, title, hash, fetchedAt },
  citations: [{ id: "c1", url, title, quote? }],
  titleOptions: string[],            // 3; first is the default
  segments: [{                       // narration units; cache unit for TTS
    id: "n01", role: "hook" | "context" | "explain" | "apply" | "cta",
    text: string,
    citationIds: string[],           // claims in this segment rely on these
  }],
  scenes: [{
    id: "s01", segmentId: "n01",
    from: 0.0, to: 1.0,              // share of the segment's audio; resolved to ms after narration
    visual:
      | { type: "avatar" }
      | { type: "diagram", template, title?, nodes: string[], edges?: [from, to, label?][], animation }
      | { type: "chart", kind, title, series: [{ label, value, sourceRef }], unit? }
      | { type: "source_image", url, alt }
      | { type: "broll", queries: string[], fallback: "diagram" | "title" }
      | { type: "title" | "quote" | "lower_third" | "cta", text, attribution? },
    caption?: string,
  }],
  shorts: [{ id: "sh1", segmentIds: string[], hook: string,
             copy: { youtube_shorts, instagram, tiktok, facebook } }],
  youtube: { title, description, tags, chapters: [{ at: segmentId, label }], categoryId },
  thumbnailText: string,
  cta: { text, url },
  syntheticMedia: true,              // pinned in code, never from the model
  estimate: { narrationChars, avatarSeconds, brollClips, … }  // filled by the producer
}
```

Chapters reference segments, not timestamps; timestamps are only known after
narration and are filled in at publish.
