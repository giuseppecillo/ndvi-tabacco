/**
 * Manual, owner-authorized external Supabase migration only.
 * Never imported by startup, build, post-merge or application code.
 * Reads the dedicated admin Secret internally, never serializes it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { checkServerIdentity, type TLSSocket } from "node:tls";
import { Client } from "pg";
import { inventoryConfig } from "../inventory/guard";
import { SUPABASE_RUNTIME_CA } from "../../src/supabase-runtime-ca";

const FILE = "lib/db/migration-preparation/migrations/clerk-email-receipts.sql";
const APPROVED_SQL_SHA256 = "23f841f4d86060a9acadbd0763fc4e1d932526c47a83d5aff15bf68ab617e4ba";
const HOST = "aws-0-eu-west-1.pooler.supabase.com";
const PROJECT = "bhnaarbzpmcniesxyldx";
const metadataSql = `
SELECT n.nspname,c.relname,c.oid,c.relkind,c.relrowsecurity,c.relforcerowsecurity,c.relacl::text,
 (SELECT jsonb_agg(jsonb_build_array(a.attnum,a.attname,format_type(a.atttypid,a.atttypmod),
   a.attnotnull,pg_get_expr(d.adbin,d.adrelid),a.attacl::text) ORDER BY a.attnum)
   FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
   WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
 (SELECT jsonb_agg(pg_get_constraintdef(k.oid) ORDER BY k.conname)
   FROM pg_constraint k WHERE k.conrelid=c.oid) AS constraints,
 (SELECT jsonb_agg(jsonb_build_array(p.polname,p.polcmd,p.polroles::text,
   pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid)) ORDER BY p.polname)
   FROM pg_policy p WHERE p.polrelid=c.oid) AS policies
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('public','agronomy_catalogue')
 AND c.relkind IN ('r','p','v','m','S','f')
ORDER BY n.nspname,c.relname`;

async function main() {
  let client: Client | undefined;
  let transaction = false, committed = false;
  let stage = "offline";
  try {
    if (process.argv.length !== 3 ||
      !["--check-only", "--apply-approved-email-registry"].includes(process.argv[2])) {
      throw Error("EXPLICIT_APPROVAL_REQUIRED");
    }
    const sql = readFileSync(FILE, "utf8");
    const digest = createHash("sha256").update(sql).digest("hex");
    if (digest !== APPROVED_SQL_SHA256) throw Error("APPROVED_SQL_CHANGED");
    if (!/^BEGIN;$/m.test(sql) || !/\nCOMMIT;\s*$/.test(sql)) throw Error("TRANSACTION_WRAPPER_MISSING");
    const body = sql.replace(/^BEGIN;\r?\n/m, "").replace(/\nCOMMIT;\s*$/, "\n");
    if (process.argv[2] === "--check-only") {
      console.log(JSON.stringify({ status: "offline_passed", sqlSha256: digest, connected: false }));
      return;
    }
    stage = "secure_connection";
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw Error("TLS_VERIFICATION_REQUIRED");
    const secret = process.env.SUPABASE_QA_ADMIN_URL;
    if (!secret) throw Error("TARGET_SECRET_MISSING");
    client = new Client(inventoryConfig(secret, { projectRef: PROJECT, host: HOST }, SUPABASE_RUNTIME_CA));
    client.on("error", () => {});
    await client.connect();
    const socket = (client as unknown as { connection: { stream: TLSSocket } }).connection.stream;
    const certificate = socket.getPeerCertificate();
    if (!socket.encrypted || !socket.authorized || socket.authorizationError ||
      !certificate.raw?.length || checkServerIdentity(HOST, certificate) ||
      !["TLSv1.2", "TLSv1.3"].includes(socket.getProtocol() ?? "")) throw Error("CLIENT_TLS_NOT_VERIFIED");
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    transaction = true;
    stage = "readonly_preconditions";
    const identity = (await client.query(`SELECT current_database() AS db,current_user::text AS role,
      pg_is_in_recovery() AS replica,current_setting('transaction_read_only') AS readonly`)).rows[0];
    if (identity.db !== "postgres" || identity.role !== "postgres" || identity.replica !== false ||
      identity.readonly !== "on") throw Error("UNEXPECTED_TARGET_IDENTITY");
    const objects = (await client.query(`SELECT to_regnamespace('clerk_mail') AS namespace,
      to_regclass('public.app_users') AS users,to_regclass('public.osservazioni') AS observations`)).rows[0];
    if (objects.namespace || !objects.users || !objects.observations) throw Error("UNEXPECTED_EXISTING_OBJECTS");
    const roles = (await client.query(`SELECT rolname FROM pg_roles
      WHERE rolname IN ('app_runtime','app_readonly','app_migrator','anon','authenticated','service_role')`)).rows;
    if (roles.length !== 6) throw Error("EXPECTED_ROLES_REQUIRED");
    await client.query("ROLLBACK");
    transaction = false;

    stage = "authorized_creation";
    await client.query("BEGIN");
    transaction = true;
    await client.query("SET LOCAL lock_timeout='3s'");
    await client.query("SET LOCAL statement_timeout='8000ms'");
    const before = JSON.stringify((await client.query(metadataSql)).rows);
    // Exactly the reviewed SQL, except transaction boundaries controlled here.
    await client.query(body);
    stage = "precommit_verification";
    const denied = (await client.query(`SELECT r,
      has_schema_privilege(r,'clerk_mail','USAGE,CREATE') AS schema_access,
      has_table_privilege(r,'clerk_mail.deliveries','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS table_access,
      has_any_column_privilege(r,'clerk_mail.deliveries','SELECT,INSERT,UPDATE,REFERENCES') AS column_access
      FROM unnest(ARRAY['anon','authenticated','service_role','app_readonly','app_migrator']) r`)).rows;
    if (denied.some(row => row.schema_access || row.table_access || row.column_access)) {
      throw Error("UNEXPECTED_EFFECTIVE_ACCESS");
    }
    const runtime = (await client.query(`SELECT
      has_schema_privilege('app_runtime','clerk_mail','USAGE') AS usage,
      has_schema_privilege('app_runtime','clerk_mail','CREATE') AS ddl,
      has_table_privilege('app_runtime','clerk_mail.deliveries','SELECT') AS read,
      has_table_privilege('app_runtime','clerk_mail.deliveries','DELETE,TRUNCATE,REFERENCES,TRIGGER') AS extra,
      (SELECT bool_and(has_column_privilege('app_runtime','clerk_mail.deliveries',n,'INSERT'))
        FROM unnest(ARRAY['email_id','payload_hash']) n) AS insert,
      (SELECT bool_and(has_column_privilege('app_runtime','clerk_mail.deliveries',n,'UPDATE'))
        FROM unnest(ARRAY['status','attempts','last_attempt_at','sent_at']) n) AS update,
      (SELECT count(*)::int FROM pg_policy WHERE polrelid='clerk_mail.deliveries'::regclass) AS policies,
      relrowsecurity AS rls,relforcerowsecurity AS forced FROM pg_class
      WHERE oid='clerk_mail.deliveries'::regclass`)).rows[0];
    if (!runtime.usage || !runtime.read || !runtime.insert || !runtime.update ||
      runtime.ddl || runtime.extra || runtime.policies !== 3 || !runtime.rls || !runtime.forced) {
      throw Error("RUNTIME_PROTECTION_FAILED");
    }
    const count = (await client.query("SELECT count(*)::int AS n FROM clerk_mail.deliveries")).rows[0].n;
    if (count !== 0) throw Error("NEW_TABLE_NOT_EMPTY");
    const after = JSON.stringify((await client.query(metadataSql)).rows);
    if (before !== after) throw Error("EXISTING_METADATA_CHANGED");
    await client.query("COMMIT");
    transaction = false;
    committed = true;
    const report = {
      status: "applied", table: "clerk_mail.deliveries", project: PROJECT,
      tlsVerified: true, officialCaVerified: true, hostnameVerified: true,
      sqlSha256: digest, singleWriteTransaction: true,
      rls: true, forceRls: true, runtimePolicies: 3,
      dataApiRolesDenied: true, readonlyAndMigratorDenied: true,
      rowsCreated: 0, existingMetadataUnchanged: true,
      existingDataDmlExecuted: false, connectionConfigurationChanged: false,
      databaseUrlChanged: false,
    };
    writeFileSync("generated-artifacts/clerk-email-migration.json", JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify(report));
  } catch (error) {
    if (client && transaction) await client.query("ROLLBACK").catch(() => {});
    const err = error as { code?: string; message?: string };
    console.error(JSON.stringify({
      status: "blocked", stage, committed,
      reason: /^[A-Z_]+$/.test(err.message ?? "") ? err.message : "OPERATION_FAILED",
      sqlstate: /^[A-Z0-9]{5}$/.test(err.code ?? "") ? err.code : undefined,
    }));
    process.exitCode = 1;
  } finally {
    if (client) await client.end();
  }
}
void main();
