/**
 * Brigham → Marketing assertions: only a request Brigham signed, for Marketing,
 * for THIS request, once. No network, no database. Run with `npm run test:brigham`.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { bodyDigest, spendJti, verifyBrighamAssertion } from "@/lib/auth/brigham-assertion";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const PATH = "/api/brigham/activity";
const req = { method: "POST", path: PATH, body: '{"view":"overview"}' };

async function sign(o: { aud?: string; body?: string; path?: string; ttl?: number; key?: typeof privateKey; act?: object; iss?: string; typ?: string; method?: string } = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return new SignJWT({ htm: o.method ?? "POST", htu: o.path ?? PATH, bdy: bodyDigest(o.body ?? req.body), act: o.act ?? { sub: "shell-tim", email: "Tim@SEO.co" } })
    .setProtectedHeader({ alg: "EdDSA", typ: o.typ ?? "erp-service+jwt" }).setIssuer(o.iss ?? "https://app.erp.io/brigham")
    .setAudience(o.aud ?? "marketing").setSubject("org-1").setJti(randomUUID()).setIssuedAt(iat).setExpirationTime(iat + (o.ttl ?? 60))
    .sign(o.key ?? privateKey);
}

async function refuses(name: string, o: Parameters<typeof sign>[0]) {
  let threw = false;
  try { await verifyBrighamAssertion(await sign(o), req, publicKey); } catch { threw = true; }
  check(`refuses ${name}`, threw);
}

(async () => {
  const v = await verifyBrighamAssertion(await sign(), req, publicKey);
  check("accepts a correct one and lower-cases the person",
    v.shellOrgId === "org-1" && v.actor.shellUserId === "shell-tim" && v.actor.email === "tim@seo.co", v);

  await refuses("one minted for another module", { aud: "crm" });
  await refuses("one minted for pm", { aud: "pm" });
  await refuses("a different body", { body: '{"view":"scheduled"}' });
  await refuses("a different endpoint", { path: "/api/brigham/other" });
  await refuses("a different method", { method: "GET" });
  await refuses("a lifetime over 120s", { ttl: 600 });
  await refuses("the wrong key", { key: other.privateKey });
  await refuses("no acting person", { act: {} });
  await refuses("another issuer", { iss: "https://evil.example" });
  await refuses("another token type", { typ: "JWT" });

  const exp = new Date(Date.now() + 60_000);
  check("spends a jti once", spendJti("j-1", exp) === true && spendJti("j-1", exp) === false);

  if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
  console.log("\nall passed");
})();
