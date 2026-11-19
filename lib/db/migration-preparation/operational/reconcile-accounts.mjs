// Explicit, one-time reconciliation. Never imported by the running application.
import { TABLES } from "./data.mjs";

export const ACCOUNT_TABLES = Object.freeze({
  app_users: TABLES.app_users,
  app_plan_state: ["key", "owner_id", "value"],
  security_events: TABLES.security_events,
});
export const CHECK_TABLES = Object.freeze({ ...TABLES, app_plan_state: ACCOUNT_TABLES.app_plan_state });
const canonical = value => JSON.stringify(value, Object.keys(value).sort());
const keyOf = table => ["security_state", "app_plan_state"].includes(table) ? "key" : "id";
const quote = name => `"${name}"`;

export function planAccountReconciliation(source, target) {
  const inserts = {};
  const summary = [];
  for (const [table, columns] of Object.entries(CHECK_TABLES)) {
    if (!Array.isArray(source[table]) || !Array.isArray(target[table])) throw Error("SNAPSHOT_INCOMPLETE");
    const key = keyOf(table);
    const destination = new Map(target[table].map(row => [row[key], row]));
    if (destination.size !== target[table].length ||
        new Set(source[table].map(row => row[key])).size !== source[table].length) throw Error("DUPLICATE_KEY");
    const missing = [];
    for (const row of source[table]) {
      if (!row[key] || columns.some(column => !Object.hasOwn(row, column)) ||
          Object.keys(row).length !== columns.length) throw Error("COLUMNS_CHANGED");
      const existing = destination.get(row[key]);
      if (existing && canonical(existing) !== canonical(row)) throw Error("EXISTING_RECORD_CONFLICT");
      if (!existing) missing.push(row);
    }
    if (missing.length && !Object.hasOwn(ACCOUNT_TABLES, table)) throw Error("NON_ACCOUNT_DATA_DIVERGED");
    inserts[table] = missing;
    summary.push({ table, source: source[table].length, target: target[table].length, add: missing.length });
  }
  const users = new Map(target.app_users.map(row => [row.email.toLowerCase(), row]));
  const clerkIds = new Set(target.app_users.map(row => row.clerk_user_id).filter(Boolean));
  for (const row of inserts.app_users) {
    if (users.has(row.email.toLowerCase()) || row.email !== row.email.toLowerCase() ||
        (row.clerk_user_id && clerkIds.has(row.clerk_user_id))) throw Error("USER_IDENTITY_CONFLICT");
    users.set(row.email.toLowerCase(), row);
    if (row.clerk_user_id) clerkIds.add(row.clerk_user_id);
  }
  return { inserts, summary };
}

export async function readAccountSnapshot(client, readOnly) {
  const snapshot = {};
  for (const [table, columns] of Object.entries(CHECK_TABLES)) {
    if (readOnly) {
      const check = await client.query("SELECT current_setting('transaction_read_only') AS ro");
      if (check.rows[0]?.ro !== "on") throw Error("READ_ONLY_REQUIRED");
    }
    // Every identifier comes from the frozen manifest, never input or a dump.
    const result = await client.query(`SELECT to_jsonb(t) AS record FROM
      (SELECT ${columns.map(quote).join(",")} FROM public.${quote(table)}
       ORDER BY ${quote(keyOf(table))} COLLATE "C") t`);
    snapshot[table] = result.rows.map(row => row.record);
  }
  return snapshot;
}

export function sameAccountSnapshot(a, b) {
  return Object.keys(CHECK_TABLES).every(table =>
    a[table].length === b[table].length && a[table].every((row, i) => canonical(row) === canonical(b[table][i])));
}

export async function insertMissingAccounts(client, plan) {
  const counts = {};
  for (const [table, columns] of Object.entries(ACCOUNT_TABLES)) {
    counts[table] = 0;
    for (const row of plan.inserts[table]) {
      // No UPDATE, DELETE, conflict overwrite, sequence reset or RLS bypass.
      const result = await client.query(
        `INSERT INTO public.${quote(table)} (${columns.map(quote).join(",")})
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(",")})`,
        columns.map(column => row[column]),
      );
      if (result.rowCount !== 1) throw Error("INSERT_NOT_CONFIRMED");
      counts[table]++;
    }
  }
  return counts;
}
