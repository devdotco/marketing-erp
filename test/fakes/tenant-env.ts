/**
 * Process environment for test/tenant-isolation-db.test.ts. Imported FIRST so it
 * runs before any module that reads the environment at load time
 * (lib/shell-token.ts builds its JWKS client from SHELL_JWKS_URL on import).
 *
 * Every secret here is generated per run and lives only in this process.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";

const url = process.env.DATABASE_URL ?? "";
let host = "";
try { host = new URL(url).hostname; } catch { /* handled below */ }
if (host !== "127.0.0.1" && host !== "localhost") {
  // These tests WRITE. Refuse anything that is not a local throwaway database.
  console.error("tenant-isolation-db: DATABASE_URL must point at a local throwaway Postgres (127.0.0.1/localhost)");
  process.exit(2);
}

(process.env as Record<string, string>).NODE_ENV = "test";
process.env.NEXTAUTH_SECRET = randomBytes(32).toString("hex");
delete process.env.AUTH_SECRET;
process.env.NEXTAUTH_URL = "http://localhost:3000/marketing/api/auth";

/** The shell's signing key for this run — its public half is served by the test's JWKS server. */
export const shellKeys = generateKeyPairSync("ed25519");
export const JWKS_PORT = 40000 + Math.floor(Math.random() * 20000);
process.env.SHELL_JWKS_URL = `http://127.0.0.1:${JWKS_PORT}/.well-known/jwks.json`;
process.env.SHELL_TOKEN_ISSUER = "https://app.vb.co";

/** Brigham's service key for this run. */
export const brighamKeys = generateKeyPairSync("ed25519");
process.env.BRIGHAM_SERVICE_PUBLIC_KEY = brighamKeys.publicKey.export({ type: "spki", format: "pem" }).toString();
