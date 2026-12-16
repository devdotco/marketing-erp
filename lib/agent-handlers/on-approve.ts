/**
 * What happens when a human approves an AWAITING_APPROVAL run.
 *
 * Before this existed, approving a run (app/api/runs/[runId]/approve/route.ts) only flipped its
 * status to APPROVED — nothing downstream ever read that status, so "approve" was a label with no
 * effect. Email Marketing's Instantly/Apollo/erp.io CRM channels are the first thing that needs
 * approval to DO something (move leads into a campaign and launch it; enrol contacts in a
 * sequence and start sending) — see lib/agent-handlers/email-marketing-channels.ts for why the
 * run only stages an inert draft/sequence up to this point.
 *
 * Generic by design rather than special-cased in the route: any agent slug can register a hook
 * here, and the route just calls whichever one matches (if any) before flipping the status. A
 * hook returns the run's new `output` (or nothing, to leave `output` as it was) and MUST be safe
 * to call twice — the approve route only ever calls it once per successful approval (a run can't
 * be approved a second time; the route's own AWAITING_APPROVAL check prevents that), but each
 * hook also re-checks for itself, so calling it out of that path (a retry, a future admin action)
 * can never enrol or send twice either.
 */

import type { AgentRun, AgentConfig, IntegrationProvider } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decryptCredentials } from "@/lib/crypto";
import { AgentInputError } from "@/lib/ai/errors";
import { resolveCrmConnection } from "@/lib/integrations/crm-connection";
import { payloadHeaders, type PayloadCredentials } from "@/lib/integrations/payload";
import {
  activateInstantlyChannel,
  activateApolloSequence,
  activateCrmSequence,
  type InstantlyChannelOutput,
  type ApolloChannelOutput,
  type CrmChannelOutput,
} from "./email-marketing-channels";
import { activateProspectorInstantlyChannel, type ProspectorInstantlyChannel } from "./prospector-outreach";
import { activateOutboundEmailDelivery, type OutboundEmailDelivery } from "./outbound-email-delivery";
import { activateOutboundLinkedinDelivery, type OutboundLinkedinDelivery } from "./outbound-linkedin-delivery";
import {
  activateOutboundBatch,
  readDeliveries,
  sendBlockReason,
  writeDeliveries,
  type BlockReason,
  type OutreachChannel,
} from "@/lib/outbound/deliveries";
import { activateOutboundRevenueDelivery, type OutboundRevenueDelivery } from "./outbound-revenue-delivery";
import { executeLinkedinEngagerBatch, summarizeBatch, type LinkedinEngagerDelivery } from "./linkedin-engager-delivery";
import {
  validateSocialAccount,
  postsStillToCreate,
  type PendingSocialPost,
  type SocialPlatformKey,
} from "./social-poster-shared";
import { publishMetaBatch, isMetaBatchSettled, type MetaStagedPost } from "./meta-poster-delivery";
import type { MetaCredentials } from "@/lib/integrations/meta";
import { publishStagedGbpPost, type StagedGbpPost } from "./gbp-publish";

/** Local SEO / GBP "One post per run": approving is what publishes the staged post. */
async function localSeoGbpOnApprove(
  run: AgentRun & { agentConfig: AgentConfig },
): Promise<Record<string, unknown> | undefined> {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const staged = output.gbpPublish as StagedGbpPost | undefined;
  // Content-plan runs stage nothing; approving them stays a label, as before.
  if (!staged || staged.postName) return;
  const published = await publishStagedGbpPost(run.agentConfig.workspaceId, staged);
  return { ...output, gbpPublish: published };
}

export type OnApproveHandler = (
  run: AgentRun & { agentConfig: AgentConfig },
) => Promise<Record<string, unknown> | undefined>;

async function emailMarketingOnApprove(
  run: AgentRun & { agentConfig: AgentConfig },
): Promise<Record<string, unknown> | undefined> {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const channelDelivery = output.channelDelivery as Record<string, unknown> | undefined;

  // Nothing staged (Mailchimp/Klaviyo, or staging itself failed), or already activated by an
  // earlier call — either way there is nothing for approval to do.
  if (!channelDelivery || channelDelivery.status !== "staged") return;

  const platform = channelDelivery.platform as IntegrationProvider;

  if (platform === "CRM_ERP_IO") {
    // No integration row to look up: the connection is derived from the workspace's shell org
    // (or, for an unlinked workspace, a super-admin's legacy key) at approval time.
    const connection = await resolveCrmConnection(run.agentConfig.workspaceId);
    if (!connection.ok) {
      throw new AgentInputError(
        `The erp.io CRM can't be reached for this workspace: ${connection.reason}`,
        "Check Settings → Integrations → erp.io CRM, then approve this run again.",
        "channel_disconnected",
      );
    }
    channelDelivery.crm = await activateCrmSequence(connection.target, channelDelivery.crm as CrmChannelOutput);
    channelDelivery.status = "activated";
    return { ...output, channelDelivery };
  }

  const integration = await prisma.integration.findUnique({
    where: { workspaceId_provider: { workspaceId: run.agentConfig.workspaceId, provider: platform } },
  });
  if (!integration) {
    throw new AgentInputError(
      `The ${platform} integration was disconnected after this campaign was staged.`,
      "Reconnect it under Settings → Integrations, then approve this run again.",
      "channel_disconnected",
    );
  }

  if (platform === "INSTANTLY") {
    const creds = await decryptCredentials<{ apiKey: string }>(integration.encryptedCredentials);
    channelDelivery.instantly = await activateInstantlyChannel(creds.apiKey, channelDelivery.instantly as InstantlyChannelOutput);
  } else if (platform === "APOLLO") {
    const creds = await decryptCredentials<{ apiKey: string }>(integration.encryptedCredentials);
    channelDelivery.apollo = await activateApolloSequence(creds.apiKey, channelDelivery.apollo as ApolloChannelOutput);
  } else {
    return;
  }

  channelDelivery.status = "activated";
  return { ...output, channelDelivery };
}

/**
 * Prospector's Instantly staging is a single channel, not a pick-one-of-three like Email
 * Marketing's — so this hook is simpler: no platform switch, just "was an Instantly campaign
 * staged, and is it still staged (not already activated, and not left in an error state)".
 */
async function prospectorOnApprove(
  run: AgentRun & { agentConfig: AgentConfig },
): Promise<Record<string, unknown> | undefined> {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const channelDelivery = output.channelDelivery as Record<string, unknown> | undefined;

  if (!channelDelivery || channelDelivery.status !== "staged" || !channelDelivery.instantly) return;

  const integration = await prisma.integration.findUnique({
    where: { workspaceId_provider: { workspaceId: run.agentConfig.workspaceId, provider: "INSTANTLY" } },
  });
  if (!integration) {
    throw new AgentInputError(
      "The Instantly integration was disconnected after this campaign was staged.",
      "Reconnect it under Settings → Integrations, then approve this run again.",
      "channel_disconnected",
    );
  }

  const creds = await decryptCredentials<{ apiKey: string }>(integration.encryptedCredentials);
  const activated = await activateProspectorInstantlyChannel(creds.apiKey, channelDelivery.instantly as ProspectorInstantlyChannel);
  channelDelivery.instantly = activated;
  channelDelivery.status = "activated";
  return { ...output, channelDelivery };
}

/**
 * Outbound Email / LinkedIn / Revenue — the Outbound Engine's three agents that write to a live
 * Instantly, Aimfox, or erp.io CRM account. Owner decision: these always stage and only ever
 * execute on a workspace admin's approval, with no `requireApproval` escape hatch (unlike, say,
 * Outbound Scout) — see lib/agent-handlers/outbound-email.ts, outbound-linkedin.ts, and
 * outbound-revenue.ts for why each one's mutating API call can't happen any earlier than this.
 * Revenue in particular is normally triggered by an Instantly/Aimfox webhook, not a person
 * clicking "run" — gating happens here, in the one place every trigger path (manual run, webhook)
 * funnels through, rather than in the webhook routes themselves.
 */
/**
 * Batched since the Outbound Engine rebuild: one Email Outbound run now stages many prospects
 * (`output.deliveries`), not just one. `output.delivery` (singular) is still read as a fallback —
 * an AWAITING_APPROVAL run staged before batching shipped has only that shape, and this hook must
 * still approve it correctly.
 *
 * Per-prospect idempotency: activateOutboundEmailDelivery() no-ops on a delivery already
 * `activated` (same check as before batching), so re-processing the array on a retry never
 * double-sends anyone already done. Abort-vs-continue rule for a failure mid-batch: if NOTHING in
 * this call has sent yet, a failure throws and the whole run reverts to AWAITING_APPROVAL for a
 * clean retry (identical to the pre-batch behaviour for a single delivery). Once at least one real
 * send has happened this call, a later failure can't safely revert — Instantly was already told to
 * send to someone — so it's recorded as `error` on that one delivery and the rest of the batch
 * keeps going, rather than losing already-sent confirmations behind a thrown exception.
 *
 * Only `staged` deliveries are sent — one already decided one at a time from SalesDeveloper
 * (rejected, skipped, or `activating` right now) is left exactly as it is — and each is re-checked
 * against sendBlockReason (suppressed / not interested / excluded / play disabled / no campaign)
 * first; a blocked one is recorded `skipped` with `blockedReason` and never sent. See
 * lib/outbound/deliveries.ts.
 */
async function outboundEmailOnApprove(
  run: AgentRun & { agentConfig: AgentConfig },
): Promise<Record<string, unknown> | undefined> {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const deliveries = readDeliveries<OutboundEmailDelivery>(output);
  if (deliveries.length === 0 || !deliveries.some((d) => d.status === "staged")) return;

  const now = new Date();
  const blockFor = await loadBlockChecker(run.agentConfig.workspaceId, deliveries, "email", now);

  let apiKey: string | undefined;
  if (deliveries.some((d) => d.status === "staged" && d.connected && !blockFor(d))) {
    apiKey = await vendorApiKey(run.agentConfig.workspaceId, "INSTANTLY");
    if (!apiKey) {
      throw new AgentInputError(
        "The Instantly integration was disconnected after these leads were staged.",
        "Reconnect it under Settings → Integrations, then approve this run again.",
        "channel_disconnected",
      );
    }
  }

  const results = await activateOutboundBatch({
    deliveries,
    blockFor,
    label: "outbound-email",
    decidedBy: run.approvedBy ?? "marketing",
    now,
    activate: (delivery) => activateOutboundEmailDelivery(delivery, { apiKey: delivery.connected ? apiKey : undefined }),
    // Best-effort pipeline bookkeeping — the lead add already happened for real (Instantly
    // rejecting it throws inside activateOutboundEmailDelivery, never reaches here); a failure
    // writing that back to the prospect record must not undo the send or block the approval from
    // completing. lib/runs/approve-run.ts's retry loop is what durably persists `activated`.
    afterActivate: (activated) => recordOutboundActivation(run.agentConfig.workspaceId, "email", activated),
  });

  return writeDeliveries(output, results);
}

/** Batched the same way and for the same reason as outboundEmailOnApprove above — see its doc
 * comment for the abort-vs-continue rule. */
async function outboundLinkedinOnApprove(
  run: AgentRun & { agentConfig: AgentConfig },
): Promise<Record<string, unknown> | undefined> {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const deliveries = readDeliveries<OutboundLinkedinDelivery>(output);
  if (deliveries.length === 0 || !deliveries.some((d) => d.status === "staged")) return;

  const now = new Date();
  const blockFor = await loadBlockChecker(run.agentConfig.workspaceId, deliveries, "linkedin", now);

  let apiKey: string | undefined;
  if (deliveries.some((d) => d.status === "staged" && d.connected && !blockFor(d))) {
    apiKey = await vendorApiKey(run.agentConfig.workspaceId, "AIMFOX");
    if (!apiKey) {
      throw new AgentInputError(
        "The Aimfox integration was disconnected after these profiles were staged.",
        "Reconnect it under Settings → Integrations, then approve this run again.",
        "channel_disconnected",
      );
    }
  }

  const results = await activateOutboundBatch({
    deliveries,
    blockFor,
    label: "outbound-linkedin",
    decidedBy: run.approvedBy ?? "marketing",
    now,
    activate: (delivery) => activateOutboundLinkedinDelivery(delivery, { apiKey: delivery.connected ? apiKey : undefined }),
    afterActivate: (activated) => recordOutboundActivation(run.agentConfig.workspaceId, "linkedin", activated),
  });

  return writeDeliveries(output, results);
}

/** The suppression check for every staged delivery in a batch, from one prospect query. */
async function loadBlockChecker<D extends OutboundEmailDelivery | OutboundLinkedinDelivery>(
  workspaceId: string,
  deliveries: D[],
  channel: OutreachChannel,
  now: Date,
): Promise<(d: D) => BlockReason | null> {
  const ids = [...new Set(deliveries.filter((d) => d.status === "staged").map((d) => d.prospectId))];
  const prospects = ids.length
    ? await prisma.outboundProspect.findMany({
        where: { workspaceId, id: { in: ids } },
        select: { id: true, status: true, excludedAt: true, excludeUntil: true, play: { select: { enabled: true } } },
      })
    : [];
  const byId = new Map(prospects.map((p) => [p.id, p]));
  return (d) => {
    const p = byId.get(d.prospectId);
    return sendBlockReason(p, p?.play, now, { channel, campaignId: d.campaignId });
  };
}

/** Decrypted Instantly / Aimfox key for a workspace, or undefined when not connected. */
export async function vendorApiKey(workspaceId: string, provider: "INSTANTLY" | "AIMFOX"): Promise<string | undefined> {
  const integration = await prisma.integration.findUnique({ where: { workspaceId_provider: { workspaceId, provider } } });
  if (!integration) return undefined;
  const creds = await decryptCredentials<{ apiKey: string }>(integration.encryptedCredentials);
  return creds.apiKey;
}

/** The prospect-side record of a send — same for the batch and per-delivery paths. Best-effort. */
export async function recordOutboundActivation(
  workspaceId: string,
  channel: OutreachChannel,
  activated: OutboundEmailDelivery | OutboundLinkedinDelivery,
): Promise<void> {
  const data =
    channel === "email"
      ? { instantlyLeadId: (activated as OutboundEmailDelivery).instantlyLeadId, status: "IN_SEQUENCE" as const }
      : { aimfoxLeadId: (activated as OutboundLinkedinDelivery).aimfoxLeadId };
  await prisma.outboundProspect
    .updateMany({ where: { id: activated.prospectId, workspaceId }, data })
    .catch((err) => console.error(`[on-approve] outbound-${channel}: could not update prospect ${activated.prospectId}:`, err));
}

/**
 * Outbound Revenue writes to the erp.io CRM, and only from here.
 *
 * The CRM connection is re-resolved at approval time rather than trusted from the staged run: a
 * workspace can be linked to its org (or have a key added) between staging and approval, and the
 * signed assertion is per-request anyway. Idempotent twice over — an already-activated delivery
 * returns untouched, and the CRM answers a repeated (prospect, event, run) with `duplicate: true`.
 */
async function outboundRevenueOnApprove(
  run: AgentRun & { agentConfig: AgentConfig },
): Promise<Record<string, unknown> | undefined> {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const delivery = output.delivery as OutboundRevenueDelivery | undefined;
  if (!delivery || delivery.status !== "staged") return;

  const connection = await resolveCrmConnection(run.agentConfig.workspaceId);
  if (!connection.ok) {
    throw new AgentInputError(
      `This workspace can't reach the erp.io CRM: ${connection.reason}`,
      "Outbound Revenue writes to app.erp.io/crm. Once the workspace is linked to its erp.io organization (or a CRM key is connected under Settings → Integrations), approve this run again — nothing has been written.",
      "crm_not_connected",
    );
  }

  const activated = await activateOutboundRevenueDelivery(delivery, { target: connection.target, via: connection.via });

  const updateData: { crmPersonId?: string; crmDealId?: string | null } = {};
  if (activated.crmPersonId) updateData.crmPersonId = activated.crmPersonId;
  if (activated.crmDealId) updateData.crmDealId = activated.crmDealId;
  if (Object.keys(updateData).length > 0) {
    await prisma.outboundProspect
      .updateMany({ where: { id: delivery.prospectId, workspaceId: run.agentConfig.workspaceId }, data: updateData })
      .catch((err) => console.error(`[on-approve] outbound-revenue: could not update prospect ${delivery.prospectId}:`, err));
  }

  return { ...output, delivery: activated, warnings: activated.warnings ?? output.warnings };
}

/**
 * LinkedIn Engager stages a BATCH of actions (up to a day's worth), not one delivery like
 * Outbound LinkedIn — see lib/agent-handlers/linkedin-engager-delivery.ts's module docstring for
 * why executeLinkedinEngagerBatch() never throws once it starts. This hook only ever throws
 * before that point, when nothing has executed yet and reverting the run to AWAITING_APPROVAL
 * (this route's own catch, below) loses nothing.
 */
async function linkedinEngagerOnApprove(
  run: AgentRun & { agentConfig: AgentConfig },
): Promise<Record<string, unknown> | undefined> {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const delivery = output.delivery as LinkedinEngagerDelivery | undefined;
  if (!delivery) return;

  let apiKey: string | undefined;
  if (delivery.connected) {
    const integration = await prisma.integration.findUnique({
      where: { workspaceId_provider: { workspaceId: run.agentConfig.workspaceId, provider: "AIMFOX" } },
    });
    if (!integration) {
      throw new AgentInputError(
        "The Aimfox integration was disconnected after this queue was staged.",
        "Reconnect it under Settings → Integrations, then approve this run again.",
        "channel_disconnected",
      );
    }
    const creds = await decryptCredentials<{ apiKey: string }>(integration.encryptedCredentials);
    apiKey = creds.apiKey;
  }

  const activated = await executeLinkedinEngagerBatch(delivery, { apiKey });
  return { ...output, delivery: activated, deliverySummary: summarizeBatch(activated) };
}

/**
 * LinkedIn Poster and X Poster share this hook: both stage a batch into `output.pendingPosts`
 * against a chosen `SocialAccount` (see lib/agent-handlers/social-poster-shared.ts for why neither
 * agent uses a `prisma.integration` row) and end AWAITING_APPROVAL with nothing sent. Approving
 * creates one SocialPost per pending post, scheduled at the time staged into it — from there,
 * app/api/cron/social-publish is what actually calls the LinkedIn/X API, reusing that cron's
 * existing token refresh and company-page handling instead of this hook duplicating it.
 *
 * Idempotent the same way outboundEmailOnApprove is: `output.createdSocialPostIds` maps each
 * pending post's stable id to the SocialPost id already created for it, so a retried call only
 * creates rows for whatever's left in postsStillToCreate() — never a second row for a post already
 * scheduled. The account is re-validated here (not just trusted from staging time) because it may
 * have been disconnected or expired in the time between staging and approval.
 */
async function socialPosterOnApprove(
  run: AgentRun & { agentConfig: AgentConfig },
): Promise<Record<string, unknown> | undefined> {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const pendingPosts = Array.isArray(output.pendingPosts) ? (output.pendingPosts as PendingSocialPost[]) : [];
  const platform = output.platform as SocialPlatformKey | undefined;
  const socialAccountId = output.socialAccountId as string | undefined;
  if (pendingPosts.length === 0 || !platform || !socialAccountId) return;

  const alreadyCreated = (output.createdSocialPostIds ?? {}) as Record<string, string>;
  const toCreate = postsStillToCreate(pendingPosts, alreadyCreated);
  if (toCreate.length === 0) return; // every pending post already has a SocialPost — nothing to do.

  const account = await prisma.socialAccount.findUnique({ where: { id: socialAccountId } });
  const validation = validateSocialAccount(account, { workspaceId: run.agentConfig.workspaceId, platform });
  if (!validation.ok) {
    throw new AgentInputError(
      validation.message,
      validation.hint,
      `social_account_${validation.code}`,
    );
  }

  const createdSocialPostIds = { ...alreadyCreated };
  for (const post of toCreate) {
    const created = await prisma.socialPost.create({
      data: {
        workspaceId: run.agentConfig.workspaceId,
        socialAccountId: account!.id,
        content: post.content,
        status: "SCHEDULED",
        scheduledAt: new Date(post.scheduledAt),
      },
    });
    createdSocialPostIds[post.id] = created.id;
  }

  return { ...output, createdSocialPostIds, scheduledCount: Object.keys(createdSocialPostIds).length };
}

/**
 * Meta Poster stages `output.pendingPosts` against the workspace's connected META `Integration`
 * (Meta has no SocialPlatform enum value, so unlike LinkedIn/X Poster it never creates a
 * SocialPost — see lib/agent-handlers/meta-poster-delivery.ts's module docstring). Approving
 * publishes every not-yet-settled post immediately via publishMetaBatch, which records a
 * published/failed/manual outcome on each post individually rather than throwing on the first
 * failure — so a bad post doesn't block the rest of the batch. Idempotent: isMetaBatchSettled()
 * short-circuits once every post has left "pending", and publishMetaBatch itself skips any post
 * already "published" or "manual" — a retried call never re-publishes.
 */
async function metaPosterOnApprove(
  run: AgentRun & { agentConfig: AgentConfig },
): Promise<Record<string, unknown> | undefined> {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const pendingPosts = Array.isArray(output.pendingPosts) ? (output.pendingPosts as MetaStagedPost[]) : [];
  if (pendingPosts.length === 0 || isMetaBatchSettled(pendingPosts)) return;

  const targetPlatforms = (output.targetPlatforms as "Facebook" | "Instagram" | "Both") ?? "Both";

  const integration = await prisma.integration.findUnique({
    where: { workspaceId_provider: { workspaceId: run.agentConfig.workspaceId, provider: "META" } },
  });
  if (!integration) {
    throw new AgentInputError(
      "The Meta integration was disconnected after this batch was staged.",
      "Reconnect it under Settings → Integrations, then approve this run again.",
      "channel_disconnected",
    );
  }
  const creds = await decryptCredentials<MetaCredentials>(integration.encryptedCredentials);

  const { posts, publishedCount } = await publishMetaBatch(pendingPosts, creds, targetPlatforms);
  return { ...output, pendingPosts: posts, publishedCount };
}

/**
 * Blog Writer: when the workspace has Payload CMS connected and the run was configured
 * to target Payload, publish the approved article as a draft. The HTML in output.content
 * is already fully rendered (with image URLs), so no re-upload is needed here.
 *
 * Idempotent: skips if cmsPublish.source is already "live" (a retried approval cannot
 * create a second post). Returns undefined when cmsTarget is "None (draft only)" or the
 * Payload integration isn't connected — those cases just flip to APPROVED with no side effect.
 */
async function blogWriterOnApprove(
  run: AgentRun & { agentConfig: AgentConfig },
): Promise<Record<string, unknown> | undefined> {
  const output = (run.output ?? {}) as Record<string, unknown>;

  const existing = output.cmsPublish as Record<string, unknown> | undefined;
  if (existing?.source === "live") return; // already published — idempotent

  const cmsTarget = String(output.cmsTarget ?? "");
  if (!cmsTarget || cmsTarget === "None (draft only)") return;
  if (cmsTarget !== "Payload") return; // WordPress/Storyblok/Webflow on-approval not yet wired

  const integration = await prisma.integration.findUnique({
    where: { workspaceId_provider: { workspaceId: run.agentConfig.workspaceId, provider: "PAYLOAD" } },
  });
  if (!integration) {
    throw new AgentInputError(
      "The Payload CMS integration was disconnected after this article was written.",
      "Reconnect it under Settings → Integrations → Payload CMS, then approve this run again.",
      "channel_disconnected",
    );
  }

  const creds = await decryptCredentials<PayloadCredentials>(integration.encryptedCredentials);

  if (creds.bodyFormat === "lexical") {
    throw new AgentInputError(
      "This connection's Body format is set to Lexical — HTML→Lexical conversion isn't implemented.",
      "Switch Body format to html under Settings → Integrations → Payload CMS, then approve again.",
      "lexical_not_supported",
    );
  }

  const html = String(output.content ?? "");
  const title = String(output.title ?? "Untitled");
  const slug = String(
    output.slug ?? title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
  );
  const metaDescription = String(output.metaDescription ?? "");

  const resp = await fetch(`${creds.baseUrl}/api/${creds.postsCollection}`, {
    method: "POST",
    redirect: "error",
    headers: { ...payloadHeaders(creds), "Content-Type": "application/json" },
    body: JSON.stringify({
      title,
      slug,
      [creds.bodyField]: html,
      excerpt: metaDescription,
      _status: "draft",
      ...(creds.tenantId ? { tenant: creds.tenantId } : {}),
    }),
  });
  if (!resp.ok) {
    throw new Error(`Payload API ${resp.status}: ${(await resp.text().catch(() => "")).slice(0, 300)}`);
  }

  const result = (await resp.json()) as { doc?: { id: string | number }; id?: string | number };
  const id = result.doc?.id ?? result.id;

  return {
    ...output,
    cmsPublish: {
      source: "live",
      cmsTarget: "Payload",
      publishStatus: "draft",
      postId: id != null ? String(id) : "unknown",
      liveUrl: `${creds.baseUrl}/admin/collections/${creds.postsCollection}`,
      publishedAt: new Date().toISOString(),
    },
  };
}

const ON_APPROVE: Partial<Record<string, OnApproveHandler>> = {
  "blog-writer": blogWriterOnApprove,
  "email-marketing": emailMarketingOnApprove,
  "prospector": prospectorOnApprove,
  "outbound-email": outboundEmailOnApprove,
  "outbound-linkedin": outboundLinkedinOnApprove,
  "outbound-revenue": outboundRevenueOnApprove,
  "linkedin-engager": linkedinEngagerOnApprove,
  "linkedin-poster": socialPosterOnApprove,
  "x-poster": socialPosterOnApprove,
  "meta-poster": metaPosterOnApprove,
  "local-seo-gbp": localSeoGbpOnApprove,
};

export function getOnApprove(agentSlug: string): OnApproveHandler | undefined {
  return ON_APPROVE[agentSlug];
}
