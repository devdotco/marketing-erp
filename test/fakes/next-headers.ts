/**
 * Stand-in for `next/headers` outside a Next request scope, for tests that call
 * real route handlers and server actions (test/tenant-isolation-db.test.ts).
 *
 * One mutable cookie jar per "request": the test sets the browser's cookies,
 * the code under test reads them through cookies()/headers() exactly as it
 * would in production — NextAuth's auth() included, which reads the session
 * cookie off headers(). Anything the code writes with cookies().set() lands
 * back in the jar so a test can assert on it.
 */
const jar = new Map<string, string>();

export const testCookies = {
  reset(values: Record<string, string> = {}) {
    jar.clear();
    for (const [k, v] of Object.entries(values)) jar.set(k, v);
  },
  get: (name: string) => jar.get(name),
  set: (name: string, value: string) => void jar.set(name, value),
  delete: (name: string) => void jar.delete(name),
};

type CookieOpts = Record<string, unknown>;

export async function cookies() {
  return {
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    has: (name: string) => jar.has(name),
    set: (nameOrObj: string | { name: string; value: string }, value?: string, _opts?: CookieOpts) => {
      if (typeof nameOrObj === "string") jar.set(nameOrObj, value ?? "");
      else jar.set(nameOrObj.name, nameOrObj.value);
    },
    delete: (name: string) => void jar.delete(name),
    toString: () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; "),
  };
}

export async function headers() {
  const h = new Headers({ host: "localhost:3000", "x-forwarded-proto": "http" });
  const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  if (cookie) h.set("cookie", cookie);
  return h;
}

export async function draftMode() {
  return { isEnabled: false, enable() {}, disable() {} };
}
