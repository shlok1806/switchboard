import type { PolicyInvalidation } from "./policy-invalidation-protocol";
import { authorityRequest } from "./policy-permits";

/** Durable authority evidence, coalesced to the latest revision per Workspace. */
export class PolicyInvalidations {
  constructor(private sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS policy_invalidations (
      workspace TEXT PRIMARY KEY, channel TEXT NOT NULL, revision INTEGER NOT NULL)`);
  }

  enqueue(workspace: string, channel: string, revision: number): void {
    this.sql.exec(
      `INSERT INTO policy_invalidations VALUES(?,?,?) ON CONFLICT(workspace) DO UPDATE SET
      channel=excluded.channel, revision=MAX(revision,excluded.revision)`,
      workspace,
      channel,
      revision,
    );
  }

  pending(): boolean {
    return this.sql.exec("SELECT workspace FROM policy_invalidations LIMIT 1").toArray().length > 0;
  }

  /** All recipients start concurrently and share the original absolute deadline. */
  async deliver(
    send: (row: PolicyInvalidation, signal: AbortSignal) => Promise<unknown>,
    deadline: number,
  ): Promise<void> {
    if (!Number.isFinite(deadline) || deadline <= Date.now()) return;
    const rows = this.sql
      .exec<PolicyInvalidation>("SELECT workspace,channel,revision FROM policy_invalidations")
      .toArray();
    await Promise.allSettled(
      rows.map(async (row) => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), remaining);
        try {
          await authorityRequest(() => send(row, controller.signal), remaining);
        } finally {
          controller.abort();
          clearTimeout(timeout);
        }
        // Even if a busy event loop delays the timeout callback, a late reply
        // cannot turn missed delivery into acknowledged deadline evidence.
        if (Date.now() >= deadline) return;
        // A late acknowledgment must not delete a newer revision queued during await.
        this.sql.exec(
          "DELETE FROM policy_invalidations WHERE workspace=? AND channel=? AND revision=?",
          row.workspace,
          row.channel,
          row.revision,
        );
      }),
    );
  }
}
