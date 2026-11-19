import app from "./app";
import { logger } from "./lib/logger";
import { verifySecuritySchema } from "./lib/security-db";
import { runProductionSmtpTest } from "./lib/clerk-email/production-test";
import {
  pool, verifyRuntimeIdentity, verifyProductionRuntimePreflight, runtimePreflightErrorCode,
} from "@workspace/db";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

try {
  const preflight = await verifyProductionRuntimePreflight(process.env);
  logger.info({ status: preflight }, "Supabase Production READ ONLY preflight");
  await verifyRuntimeIdentity(pool, process.env.NITROCROP_DB_BACKEND === "supabase");
  // Only non-secret effective settings. Supabase "passed" is emitted only
  // after the mandatory role/TLS/read-only/ROLLBACK check has returned.
  logger.info(
    {
      backend: process.env.NITROCROP_DB_BACKEND ?? "replit",
      runtimeIdentity: process.env.NITROCROP_DB_BACKEND === "supabase" ? "passed" : "not_required",
      maintenance: process.env.NITROCROP_MIGRATION_PAUSE === "1",
      pilotAccounts: (process.env.NITROCROP_MIGRATION_QA_CLERK_IDS ?? "")
        .split(",").filter(value => value.trim()).length,
    },
    "Operational database verification completed",
  );
} catch (error) {
  // Only a closed, safe category: no raw driver error, message, SQL or URL.
  logger.error(
    { preflightCode: runtimePreflightErrorCode(error) },
    "Database connection preflight failed; startup aborted without schema changes",
  );
  await pool.end();
  process.exit(1);
}
await verifySecuritySchema();
logger.info("Read-only application schema verification passed; automatic migrations disabled");
app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  // Inert unless explicitly enabled in Production by the owner. Uses only the
  // existing receipt registry; no DDL, public endpoint or automatic retry.
  void runProductionSmtpTest({ env: process.env, pool, log: logger }).catch(() => {
    logger.error({ code: "SMTP_DIRECT_TEST_FAILED", deliveryStage: "unknown",
      deliveryReason: "unclassified" }, "SMTP test stopped");
  });
  void runProductionSmtpTest({ env: process.env, pool, log: logger, mode: "invitation" }).catch(() => {
    logger.error({ code: "SMTP_DIRECT_TEST_FAILED", deliveryStage: "unknown",
      deliveryReason: "unclassified" }, "Invitation SMTP test stopped");
  });
  void runProductionSmtpTest({ env: process.env, pool, log: logger, mode: "password-change" }).catch(() => {
    logger.error({ code: "SMTP_DIRECT_TEST_FAILED", channel: "password_change",
      deliveryStage: "unknown", deliveryReason: "unclassified" }, "Password notice SMTP test stopped");
  });
});
