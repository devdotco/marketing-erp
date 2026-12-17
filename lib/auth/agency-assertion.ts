import { jwtVerify, type JWTVerifyGetKey, type KeyObject, type CryptoKey } from "jose";
import { SHELL_ISSUER, shellKeySet } from "@/lib/shell-token";

/**
 * Agency rollup assertions: app.erp.io/agency → Marketing, signed by the SHELL.
 *
 * /agency asks the shell to sign each rollup request; the shell checks that the
 * client org really is a client of the asking agency and signs a short JWT with
 * its existing module-token Ed25519 key. So the key and issuer are exactly the
 * ones the hand-off token uses (lib/shell-token.ts) — no new key, no new env var.
 * What keeps the two token kinds apart is the type and audience:
 *  - header `typ` must be `erp-agency+jwt` (a hand-off token is plain JWT);
 *  - `aud` must be `agency:marketing`, never the bare `marketing` a hand-off
 *    token carries — so verifyShellToken refuses these, and this refuses those.
 *
 * Bound to the request: `htm` must equal the method and `htu` the route's own
 * path WITHOUT the /marketing mount and without query (`/api/agency/rollup`).
 * Lifetime at most 60 s, clockTolerance 5 s. Read-only GET, so no jti store.
 *
 * `sub` is the CLIENT's shell org id and the only thing the request is scoped by.
 * `agy` (agency org id) and `rel` (relationship status) are informational.
 */

export const AGENCY_JWT_TYPE = "erp-agency+jwt";
export const AGENCY_AUDIENCE = "agency:marketing";
export const AGENCY_MAX_TTL_SECONDS = 60;

export type AgencyVerificationKey = CryptoKey | KeyObject | Uint8Array | JWTVerifyGetKey;

export class AgencyAssertionError extends Error {}

export type VerifiedAgencyAssertion = {
  clientOrgId: string;
  agencyOrgId: string | null;
  relationship: "active" | "paused" | null;
  jti: string;
};

export async function verifyAgencyAssertion(
  token: string,
  request: { method: string; path: string },
  key: AgencyVerificationKey = shellKeySet,
  opts: { issuer?: string; now?: Date } = {},
): Promise<VerifiedAgencyAssertion> {
  const { payload, protectedHeader } = await jwtVerify(token, key as Parameters<typeof jwtVerify>[1], {
    issuer: opts.issuer ?? SHELL_ISSUER,
    audience: AGENCY_AUDIENCE,
    algorithms: ["EdDSA"],
    typ: AGENCY_JWT_TYPE,
    currentDate: opts.now,
    clockTolerance: 5,
  });

  // jose normalizes an `application/` prefix and case; the contract wants exactly this.
  if (protectedHeader.typ !== AGENCY_JWT_TYPE) throw new AgencyAssertionError("wrong token type");
  // One audience only — an array also naming a module key is not this token.
  if (payload.aud !== AGENCY_AUDIENCE && !(Array.isArray(payload.aud) && payload.aud.length === 1 && payload.aud[0] === AGENCY_AUDIENCE)) {
    throw new AgencyAssertionError("wrong audience");
  }
  if (typeof payload.sub !== "string" || !payload.sub.trim()) throw new AgencyAssertionError("no client organization");
  if (typeof payload.jti !== "string" || !payload.jti) throw new AgencyAssertionError("no jti");
  if (typeof payload.iat !== "number" || typeof payload.exp !== "number") throw new AgencyAssertionError("no iat/exp");
  if (payload.exp - payload.iat > AGENCY_MAX_TTL_SECONDS) throw new AgencyAssertionError("lifetime too long");
  if (payload.htm !== request.method.toUpperCase()) throw new AgencyAssertionError("method mismatch");
  if (payload.htu !== request.path) throw new AgencyAssertionError("path mismatch");

  return {
    clientOrgId: payload.sub,
    agencyOrgId: typeof payload.agy === "string" ? payload.agy : null,
    relationship: payload.rel === "active" || payload.rel === "paused" ? payload.rel : null,
    jti: payload.jti,
  };
}
