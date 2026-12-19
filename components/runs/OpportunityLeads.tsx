"use client";

import { useState } from "react";

/**
 * Opportunity Radar's run view: one card per lead, with the post link and a
 * copy button for the DM, so the email's "see this run" link lands somewhere
 * a person can act from in two clicks.
 */

interface Lead {
  key: string;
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
  contact?: {
    emails: { email: string; type: string; status: string }[];
    phones: { phone: string; doNotCall: boolean }[];
    title?: string;
    company?: string;
    location?: string;
  };
  contactChecked?: boolean;
  unverified?: boolean;
}

interface Rejected {
  key: string;
  sourceUrl: string;
  reason: string;
  score: number;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

export function OpportunityLeads({ output }: { output: Record<string, unknown> }) {
  const leads = (Array.isArray(output["leads"]) ? output["leads"] : []) as Lead[];
  const rejected = (Array.isArray(output["rejected"]) ? output["rejected"] : []) as Rejected[];
  const summary = typeof output["summary"] === "string" ? output["summary"] : "";
  const emailError = typeof output["emailError"] === "string" ? output["emailError"] : "";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="card">
        <h2 style={{ fontSize: 14, fontWeight: 600, marginBottom: 6 }}>Opportunities</h2>
        <p style={{ fontSize: 13, color: "var(--text-muted)" }}>{summary}</p>
        {emailError && <p style={{ fontSize: 12, color: "var(--warning)", marginTop: 8 }}>{emailError}</p>}
      </div>

      {leads.map((lead) => (
        <div key={lead.key} className="card">
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
            <span className="badge badge-muted">{lead.brand}</span>
            <span style={{ fontSize: 12, color: "var(--text-dim)" }}>
              Fit {lead.score}/100 · {lead.platform} · {lead.ageLabel}
              {lead.commentCount !== undefined ? ` · ${lead.commentCount} comments` : ""}
            </span>
          </div>
          <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>{lead.need}</h3>
          <p style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 10 }}>
            {lead.posterUrl ? (
              <a href={lead.posterUrl} target="_blank" rel="noreferrer" style={{ color: "inherit", fontWeight: 600 }}>
                {lead.poster}
              </a>
            ) : (
              <strong>{lead.poster}</strong>
            )}
            {lead.posterHeadline ? ` · ${lead.posterHeadline}` : ""}
          </p>
          {lead.contact ? (
            <div style={{ fontSize: 13, border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 10, marginBottom: 10 }}>
              {lead.contact.emails.map((e) => (
                <div key={e.email}>
                  Email: <a href={`mailto:${e.email}`}>{e.email}</a>{" "}
                  <span style={{ color: "var(--text-dim)" }}>
                    · {e.type}, {e.status}
                  </span>
                </div>
              ))}
              {lead.contact.phones.map((p) => (
                <div key={p.phone}>
                  Phone: <a href={`tel:${p.phone}`}>{p.phone}</a>
                  {p.doNotCall && <span style={{ color: "var(--danger, #b91c1c)" }}> · Do Not Call list</span>}
                </div>
              ))}
              <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: 4 }}>
                From LeadOcean
                {[lead.contact.title, lead.contact.company, lead.contact.location].filter(Boolean).length
                  ? ` · on file: ${[lead.contact.title, lead.contact.company, lead.contact.location].filter(Boolean).join(", ")}`
                  : ""}
              </div>
            </div>
          ) : lead.contactChecked ? (
            <p style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 10 }}>No email or phone on file (LeadOcean).</p>
          ) : null}
          {lead.unverified ? (
            <p style={{ fontSize: 12, color: "var(--text-muted)", background: "var(--surface-2)", borderRadius: "var(--radius)", padding: "8px 10px", marginBottom: 10 }}>
              Google snippet only: LinkedIn would not show this post logged out. Open it and read it before sending the DM.
            </p>
          ) : null}
          <blockquote style={{ fontSize: 13, color: "var(--text-muted)", borderLeft: "3px solid var(--border)", paddingLeft: 10, margin: "0 0 10px" }}>
            {lead.excerpt}
          </blockquote>
          <p style={{ fontSize: 13, marginBottom: 10 }}>
            <strong>Why it fits:</strong> {lead.whyFit}
          </p>
          <div style={{ fontSize: 13, whiteSpace: "pre-wrap", background: "var(--surface-2)", borderRadius: "var(--radius)", padding: 12, marginBottom: 10 }}>
            {lead.dmDraft}
          </div>
          {lead.commentDraft && (
            <div style={{ fontSize: 12, whiteSpace: "pre-wrap", color: "var(--text-muted)", border: "1px dashed var(--border)", borderRadius: "var(--radius)", padding: 10, marginBottom: 10 }}>
              Comment: {lead.commentDraft}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <a href={lead.sourceUrl} target="_blank" rel="noreferrer" className="btn btn-primary btn-sm">
              Open the post
            </a>
            <CopyButton text={lead.dmDraft} label="Copy DM" />
            {lead.commentDraft && <CopyButton text={lead.commentDraft} label="Copy comment" />}
          </div>
        </div>
      ))}

      {rejected.length > 0 && (
        <details className="card">
          <summary style={{ fontSize: 12, color: "var(--text-dim)", cursor: "pointer" }}>
            {rejected.length} post{rejected.length === 1 ? "" : "s"} checked and rejected
          </summary>
          <ul style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 10, paddingLeft: 18 }}>
            {rejected.map((r) => (
              <li key={r.key} style={{ marginBottom: 6 }}>
                <a href={r.sourceUrl} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>
                  {r.sourceUrl.replace(/^https?:\/\/(www\.)?/, "").slice(0, 70)}
                </a>{" "}
                — {r.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
