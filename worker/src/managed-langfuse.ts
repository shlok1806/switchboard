// Managed credentials live only in Organization. Channel journals contain identifiers only.
import type { LangfuseConnection } from "../../shared/src/index";
import { connection, type StoredLangfuse } from "./langfuse";

export type LangfuseCommand =
  | { kind: "read" }
  | { kind: "put"; stored: StoredLangfuse }
  | { kind: "delete" }
  | { kind: "migrate.prepare"; id: string; stored: StoredLangfuse }
  | { kind: "migrate.activate"; id: string };
export interface ManagedLangfuseMetadata {
  langfuse: LangfuseConnection | null;
  migrationId?: string;
}
export type IntegrationRow = {
  body: string;
  migration: string | null;
  phase: "prepared" | "active";
};
export class OrganizationLangfuse {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS integration_langfuse (
      workspace TEXT NOT NULL, channel TEXT NOT NULL, body TEXT NOT NULL, migration TEXT, phase TEXT NOT NULL,
      PRIMARY KEY(workspace,channel))`);
  }
  get(workspace: string, channel: string): IntegrationRow | undefined {
    return this.sql
      .exec<IntegrationRow>(
        "SELECT body,migration,phase FROM integration_langfuse WHERE workspace=? AND channel=?",
        workspace,
        channel,
      )
      .toArray()[0];
  }
  metadata(workspace: string, channel: string): ManagedLangfuseMetadata {
    const row = this.get(workspace, channel);
    return {
      langfuse: row?.phase === "active" ? connection(JSON.parse(row.body)) : null,
      ...(row?.migration && row.phase === "prepared" ? { migrationId: row.migration } : {}),
    };
  }
  apply(workspace: string, channel: string, command: LangfuseCommand): boolean {
    const row = this.get(workspace, channel);
    if (command.kind === "read") return true;
    if (command.kind === "delete") {
      this.sql.exec("DELETE FROM integration_langfuse WHERE workspace=? AND channel=?", workspace, channel);
      return true;
    }
    if (command.kind === "migrate.activate") {
      if (row?.migration !== command.id) return false;
      this.sql.exec(
        "UPDATE integration_langfuse SET phase='active' WHERE workspace=? AND channel=?",
        workspace,
        channel,
      );
      return true;
    }
    if (command.kind === "migrate.prepare") {
      if (row) return row.migration === command.id && row.body === JSON.stringify(command.stored);
      this.sql.exec(
        "INSERT INTO integration_langfuse VALUES(?,?,?,?,'prepared')",
        workspace,
        channel,
        JSON.stringify(command.stored),
        command.id,
      );
      return true;
    }
    if (row?.phase === "prepared") return false;
    this.sql.exec(
      "INSERT OR REPLACE INTO integration_langfuse VALUES(?,?,?,NULL,'active')",
      workspace,
      channel,
      JSON.stringify(command.stored),
    );
    return true;
  }
}
