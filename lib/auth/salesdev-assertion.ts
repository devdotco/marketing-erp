import { importSPKI, jwtVerify, type KeyObject, type CryptoKey } from 'jose';
import { BASE_PATH } from '@/lib/base-path';
import { AssertionError, SERVICE_AUDIENCE, SERVICE_JWT_TYPE, SERVICE_MAX_TTL_SECONDS, bodyDigest } from './brigham-assertion';

/**
 * SalesDeveloper (app.erp.io/sdr, module key `salesdev`) → Marketing service assertions.
 *
 * Same family and checks as lib/auth/brigham-assertion.ts — Ed25519, typ
 * `erp-service+jwt`, aud `marketing`, bound to method (htm), path (htu) and body
 * (bdy), ≤120s lifetime, single-use jti (spent with brigham-assertion's
 * `spendJti`) — with two differences:
 *  - issuer `https://app.erp.io/sdr` and its own key (SALESDEV_SERVICE_PUBLIC_KEY),
 *    and the header `kid` must name it (`salesdev-1` unless SALESDEV_SERVICE_KEY_ID
 *    says otherwise);
 *  - `act` ({ email, name? }) is optional and parsed leniently (anything malformed
 *    is just `act: null`). It names the person SalesDeveloper is acting for, so a
 *    decision can be recorded against them; it is NEVER used for authorization —
 *    the organization in `sub` is the only thing a request is scoped by.
 *
 * htu is the request path WITHOUT query string. SalesDeveloper signs the
 * mounted form (`/marketing/api/salesdev/signals`); the unmounted app path
 * Brigham uses (`/api/salesdev/signals`) is accepted too — both name exactly
 * this endpoint and nothing else.
 *
 * Marketing holds only the public half, so it can check SalesDeveloper sent a
 * request but never mint one. Unset key = nothing verifies (fails closed).
 */

export const SALESDEV_SERVICE_ISSUER = 'https://app.erp.io/sdr';
export const SALESDEV_DEFAULT_KID = 'salesdev-1';

function normalizePem(value: string): string {
  return value.replace(/\\+n/g, '\n').trim();
}

let cached: { pem: string; key: Promise<CryptoKey | KeyObject> } | null = null;

export async function salesdevServiceKey(): Promise<CryptoKey | KeyObject> {
  const pem = process.env.SALESDEV_SERVICE_PUBLIC_KEY;
  if (!pem) throw new AssertionError('SALESDEV_SERVICE_PUBLIC_KEY is not set');
  if (!cached || cached.pem !== pem) cached = { pem, key: importSPKI(normalizePem(pem), 'EdDSA') };
  try {
    return await cached.key;
  } catch {
    cached = null;
    throw new AssertionError('SALESDEV_SERVICE_PUBLIC_KEY is not a valid Ed25519 public key');
  }
}

export type SalesdevActor = { email: string; name?: string };
export type VerifiedSalesdevAssertion = { shellOrgId: string; jti: string; expiresAt: Date; act: SalesdevActor | null };

/** Lenient: an object with a plausible `email` string, else null. */
export function parseSalesdevActor(raw: unknown): SalesdevActor | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as { email?: unknown; name?: unknown };
  if (typeof o.email !== 'string') return null;
  const email = o.email.trim().toLowerCase();
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 200) : undefined;
  return name ? { email, name } : { email };
}

/**
 * `path` is the app path without the mount, e.g. `/api/salesdev/signals`. A list
 * is accepted for a path with an encoded segment (the decision endpoint's id),
 * where the signer and Next may spell the same path differently; every entry must
 * name the same endpoint.
 */
export async function verifySalesdevAssertion(
  token: string,
  request: { method: string; path: string | string[]; body: string },
  key: CryptoKey | KeyObject,
  now = new Date(),
): Promise<VerifiedSalesdevAssertion> {
  const { payload, protectedHeader } = await jwtVerify(token, key, {
    issuer: SALESDEV_SERVICE_ISSUER,
    audience: SERVICE_AUDIENCE,
    algorithms: ['EdDSA'],
    typ: SERVICE_JWT_TYPE,
    currentDate: now,
    clockTolerance: 5,
  });

  const kid = process.env.SALESDEV_SERVICE_KEY_ID || SALESDEV_DEFAULT_KID;
  if (protectedHeader.kid !== kid) throw new AssertionError('unknown key id');
  if (typeof payload.sub !== 'string' || !payload.sub.trim()) throw new AssertionError('no organization');
  if (typeof payload.jti !== 'string' || !payload.jti) throw new AssertionError('no jti');
  if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') throw new AssertionError('no iat/exp');
  if (payload.exp - payload.iat > SERVICE_MAX_TTL_SECONDS) throw new AssertionError('lifetime too long');
  if (payload.htm !== request.method.toUpperCase()) throw new AssertionError('method mismatch');
  const paths = Array.isArray(request.path) ? request.path : [request.path];
  if (!paths.some((p) => payload.htu === `${BASE_PATH}${p}` || payload.htu === p)) throw new AssertionError('path mismatch');
  if (payload.bdy !== bodyDigest(request.body)) throw new AssertionError('body mismatch');

  return { shellOrgId: payload.sub, jti: payload.jti, expiresAt: new Date(payload.exp * 1000), act: parseSalesdevActor(payload.act) };
}
