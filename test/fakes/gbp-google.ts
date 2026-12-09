export async function googleCredentials() {
  return { access_token: "tok", account_id: "acc1", location_id: "loc1" };
}
export function liveCallFailed(provider: string, detail: string) {
  return new Error(`${provider}: ${detail}`);
}
export async function resolvePropertyOverride(_p: string, _c: unknown, override: string) {
  return override;
}
