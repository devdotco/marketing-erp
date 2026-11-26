/**
 * Video files live in Cloudflare R2 (S3-compatible), never in Postgres. The app
 * only ever hands out short-lived presigned URLs: the render worker PUTs to one,
 * and the publishers read from one (Facebook and Instagram fetch the file
 * themselves; YouTube and TikTok are pushed the bytes in ranges).
 *
 * SigV4 query signing is done here by hand — it is ~40 lines, and the AWS SDK
 * would be the largest dependency in the app for two URL shapes.
 *
 * Env: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET.
 * Without them (local dev), VIDEO_STORAGE_DIR makes keys plain files on disk.
 */
import { createHash, createHmac } from "crypto";
import { open, stat } from "fs/promises";
import path from "path";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const hmac = (key: Buffer | string, s: string) => createHmac("sha256", key).update(s).digest();
/** RFC 3986, as SigV4 wants it: everything but unreserved characters escaped. */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export type PresignInput = {
  method: "GET" | "PUT" | "HEAD";
  host: string;
  /** Already including the bucket for path-style hosts; segments are escaped here. */
  path: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  expiresSec: number;
  now?: Date;
};

export function presignUrl(p: PresignInput): string {
  const now = p.now ?? new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${p.region}/s3/aws4_request`;
  const uri = p.path.split("/").map(enc).join("/");
  const query = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${p.accessKeyId}/${scope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(p.expiresSec)],
    ["X-Amz-SignedHeaders", "host"],
  ]
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .sort()
    .join("&");
  const canonical = [p.method, uri, query, `host:${p.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const kDate = hmac(`AWS4${p.secretAccessKey}`, day);
  const kSigning = hmac(hmac(hmac(kDate, p.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", kSigning).update(toSign).digest("hex");
  return `https://${p.host}${uri}?${query}&X-Amz-Signature=${signature}`;
}

function r2() {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET) return null;
  return { account: R2_ACCOUNT_ID, accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY, bucket: R2_BUCKET };
}

export function storageConfigured(): boolean {
  return Boolean(r2() || process.env.VIDEO_STORAGE_DIR);
}

/** A presigned URL for one object. Throws when no storage is configured. */
export function objectUrl(key: string, method: "GET" | "PUT" | "HEAD" = "GET", expiresSec = 3600): string {
  const c = r2();
  if (!c) throw new Error("Video storage is not configured (R2_* env)");
  return presignUrl({
    method,
    host: `${c.account}.r2.cloudflarestorage.com`,
    path: `/${c.bucket}/${key}`,
    region: "auto",
    accessKeyId: c.accessKeyId,
    secretAccessKey: c.secretAccessKey,
    expiresSec,
  });
}

/** What a publisher needs from a stored file: a URL a platform can fetch, its size, and byte ranges to push. */
export type StoredFile = {
  key: string;
  size: number;
  /** Fetchable by the platform for the next hour. Null in local-disk mode. */
  publicUrl: string | null;
  /** Inclusive start, exclusive end. */
  read(start: number, end: number): Promise<Uint8Array<ArrayBuffer>>;
};

export async function openStoredFile(key: string, fetchImpl: typeof fetch = fetch): Promise<StoredFile> {
  if (!r2() && process.env.VIDEO_STORAGE_DIR) {
    const file = path.join(process.env.VIDEO_STORAGE_DIR, key);
    const { size } = await stat(file);
    return {
      key,
      size,
      publicUrl: null,
      async read(start, end) {
        const fh = await open(file, "r");
        try {
          const buf = Buffer.alloc(end - start);
          await fh.read(buf, 0, buf.length, start);
          return buf;
        } finally {
          await fh.close();
        }
      },
    };
  }
  const url = objectUrl(key, "GET");
  const head = await fetchImpl(objectUrl(key, "HEAD"), { method: "HEAD" });
  if (!head.ok) throw new Error(`Stored video ${key} is missing (${head.status})`);
  const size = Number(head.headers.get("content-length") ?? 0);
  return {
    key,
    size,
    publicUrl: url,
    async read(start, end) {
      const res = await fetchImpl(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
      if (!res.ok) throw new Error(`Reading ${key} bytes ${start}-${end - 1} failed (${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
