/**
 * Row lock on one AgentRun for the rest of the enclosing interactive transaction. Every write to an
 * Outbound Email / LinkedIn run's `output.deliveries` that can race another (per-delivery decisions,
 * the batch approval's persist / release, a whole-run reject) takes it first and re-reads the row,
 * so decisions on different deliveries of one run serialize instead of overwriting each other.
 * Never held across a vendor call — see lib/outbound/decide-delivery.ts.
 */
export type LockingTx = {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
};

export async function lockRun(tx: LockingTx, runId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "AgentRun" WHERE "id" = ${runId} FOR UPDATE`;
}
