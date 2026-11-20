import { z } from "zod";
import type { Pool, PoolClient } from "pg";
import { invitationSmtpEnv, messageFingerprint, smtpConfig, smtpTestConfigurationIssues,
  smtpTestConfigurationReport, type ClerkEmailMessage } from "./message";
import { deliveryDiagnostic, deliveryFailure, type DeliveryStage } from "./diagnostics";
import { verifyAndSendSmtpTest } from "./smtp";

// Stable activation flag; the fifth attempt was explicitly requested by the owner.
// Never rotate this receipt automatically or reset an earlier receipt.
// Once claimed, even an uncertain SMTP outcome must never be retried on restart.
export const SMTP_TEST_CAMPAIGN = "aruba-direct-v1";
export const SMTP_TEST_RECEIPT = "ema_direct_smtp_aruba_v5";
export const SMTP_INVITATION_CAMPAIGN = "aruba-invito-v1";
// Second invitation attempt explicitly authorized by the owner after SMTP 535.
// Preserve the failed first receipt; never rotate on restart or failure.
export const SMTP_INVITATION_RECEIPT = "ema_direct_smtp_invito_v2";
export const SMTP_ACCOUNT_NOTICES_CAMPAIGN = "aruba-account-notices-v1";
export const SMTP_PASSWORD_NOTICE_RECEIPT = "ema_direct_smtp_password_notice_v1";
type TestLogger = {
  info(fields: object, message: string): void;
  error(fields: object, message: string): void;
};
type SendTest = typeof verifyAndSendSmtpTest;
type Dependencies = {
  env: NodeJS.ProcessEnv;
  pool: Pick<Pool, "connect">;
  log: TestLogger;
  send?: SendTest;
  mode?: "invitation" | "password-change";
};

export async function runProductionSmtpTest({ env, pool, log, send = verifyAndSendSmtpTest, mode }: Dependencies) {
  const invitation = mode === "invitation";
  const passwordChange = mode === "password-change";
  // This noncredential activation value may acquire padding in the settings UI.
  // Normalize only its surrounding whitespace, never SMTP credentials/addresses.
  const activation = env.NITROCROP_SMTP_TEST_ONCE?.trim();
  const paired = activation === SMTP_ACCOUNT_NOTICES_CAMPAIGN && Boolean(mode);
  // The password notice is available only in the explicitly activated pair.
  if (passwordChange && !paired) return;
  const campaign = paired ? SMTP_ACCOUNT_NOTICES_CAMPAIGN
    : invitation ? SMTP_INVITATION_CAMPAIGN : SMTP_TEST_CAMPAIGN;
  const receipt = passwordChange ? SMTP_PASSWORD_NOTICE_RECEIPT
    : invitation ? SMTP_INVITATION_RECEIPT : SMTP_TEST_RECEIPT;
  // Default path performs no DB access, configuration read or SMTP operation.
  if (activation !== campaign) return;
  const recipientSetting = paired
    ? env.NITROCROP_SMTP_ACCOUNT_TEST_TO !== undefined
      ? "NITROCROP_SMTP_ACCOUNT_TEST_TO" : "NITROCROP_SMTP_TEST_TO"
    : invitation && env.NITROCROP_SMTP_INVITO_TEST_TO !== undefined
      ? "NITROCROP_SMTP_INVITO_TEST_TO" : "NITROCROP_SMTP_TEST_TO";
  const recipient = env[recipientSetting];
  if (mode) {
    const baseLog = log;
    log = {
      info: (fields, message) => baseLog.info({ ...fields, campaign, recipientSetting,
        channel: invitation ? "invitation" : "password_change" }, message),
      error: (fields, message) => baseLog.error({ ...fields, campaign, recipientSetting,
        channel: invitation ? "invitation" : "password_change" }, message),
    };
  }
  // Explicit dedicated settings take precedence, even if invalid. The owner
  // also configures the shared TEST_TO setting: never overwrite it with undefined.
  // Mailbox credentials remain strictly channel-specific, with no fallback.
  if (mode) env = { ...env, ...(invitation ? invitationSmtpEnv(env) : {}),
    NITROCROP_SMTP_TEST_TO: recipient };
  if (env.NODE_ENV !== "production" || env.NITROCROP_DB_BACKEND !== "supabase") {
    log.error({ code: "SMTP_DIRECT_TEST_BLOCKED", reason: "production_supabase_required" },
      "SMTP test not executed");
    return;
  }

  const configurationIssues = smtpTestConfigurationIssues(env);
  if (configurationIssues.length > 0) {
    log.error({ code: "SMTP_DIRECT_TEST_FAILED", deliveryStage: "smtp_config",
      deliveryReason: "invalid_configuration", configurationIssues,
      configurationChecks: smtpTestConfigurationReport(env) }, "SMTP test not executed");
    return;
  }
  // Operator can publish diagnostics without allowing a connection or a send,
  // even when all fields are valid. This does not consume the durable attempt.
  if (env.NITROCROP_SMTP_TEST_DIAGNOSTIC_ONLY === "1") {
    log.info({ code: "SMTP_DIRECT_TEST_CONFIG_VALID", diagnosticOnly: true,
      configurationChecks: smtpTestConfigurationReport(env) },
      "SMTP configuration valid; no DB or SMTP connection attempted");
    return;
  }

  let message: ClerkEmailMessage;
  try {
    smtpConfig(env); // Only validate; never print Zod errors or input values.
    const to = z.string().email().refine(value => !/[\r\n]/.test(value))
      .parse(env.NITROCROP_SMTP_TEST_TO);
    message = {
      id: receipt, object: "email", delivered_by_clerk: false,
      to_email_address: to,
      subject: paired
        ? invitation ? "NitroCrop NDVI — TEST invito account" : "NitroCrop NDVI — TEST notifica cambio password"
        : "Test SMTP Aruba da Nitrocrop",
      body_plain: paired
        ? invitation
          ? "EMAIL DI PROVA. Questa email verifica il canale SMTP dedicato agli inviti account NitroCrop NDVI. Non è un invito reale, non contiene collegamenti di accesso e non è stato creato alcun nuovo account."
          : "EMAIL DI PROVA. Questa email verifica il canale SMTP delle notifiche di cambio password NitroCrop NDVI. La tua password NON è stata cambiata. Non è richiesta alcuna azione e non sono presenti codici o collegamenti di accesso."
        : "Questa email verifica l’invio diretto dal backend Replit tramite Aruba, senza coinvolgere Clerk.",
    };
  } catch {
    log.error({ code: "SMTP_DIRECT_TEST_FAILED", deliveryStage: "smtp_config",
      deliveryReason: "invalid_configuration" }, "SMTP test not executed");
    return;
  }

  let stage: DeliveryStage = "db_connect";
  let client: PoolClient | undefined;
  let transaction = false;
  try {
    client = await pool.connect();
    stage = "db_begin";
    await client.query("BEGIN");
    transaction = true;
    stage = "db_settings";
    await client.query("SET LOCAL lock_timeout = '1000ms'");
    await client.query("SET LOCAL statement_timeout = '2000ms'");
    stage = "receipt_insert";
    const claim = await client.query(
      `INSERT INTO clerk_mail.deliveries(email_id,payload_hash) VALUES($1,$2)
       ON CONFLICT(email_id) DO NOTHING RETURNING email_id`,
      [receipt, messageFingerprint(message)],
    );
    stage = "db_commit";
    // Claim MUST be committed BEFORE verify/send. Unknown commit => no send.
    await client.query("COMMIT");
    transaction = false;
    if (claim.rows.length !== 1) {
      log.info({ code: "SMTP_DIRECT_TEST_SKIPPED", reason: "already_claimed" },
        "SMTP test already claimed; no automatic retry");
      return;
    }
    client.release();
    client = undefined;

    log.info({ code: "SMTP_DIRECT_TEST_CLAIMED", configuration: "valid" },
      "SMTP single attempt durably claimed");
    // No retry loop, background queue, webhook, Clerk API or user session.
    stage = "smtp_send";
    const result = await send(message, env, () => {
      log.info({ code: "SMTP_DIRECT_TEST_VERIFIED", tls: "passed",
        certificateVerification: true, hostnameVerification: true,
        authentication: "passed", port: 465 },
      "SMTP TLS connection and authentication verified");
    });
    log.info({ code: "SMTP_DIRECT_TEST_ACCEPTED", ...result, inboxDelivery: "unconfirmed" },
      "SMTP server accepted test; recipient must confirm inbox delivery");

    stage = "db_connect";
    client = await pool.connect();
    stage = "db_begin";
    await client.query("BEGIN");
    transaction = true;
    stage = "db_settings";
    await client.query("SET LOCAL lock_timeout = '1000ms'");
    await client.query("SET LOCAL statement_timeout = '2000ms'");
    stage = "receipt_sent";
    await client.query(
      `UPDATE clerk_mail.deliveries SET status='sent',attempts=attempts+1,
       last_attempt_at=now(),sent_at=now() WHERE email_id=$1`, [receipt],
    );
    stage = "db_commit";
    await client.query("COMMIT");
    transaction = false;
    log.info({ code: "SMTP_DIRECT_TEST_RECORDED" }, "SMTP test acceptance recorded");
  } catch (error) {
    log.error({ code: "SMTP_DIRECT_TEST_FAILED", ...deliveryDiagnostic(deliveryFailure(stage, error)) },
      "SMTP test stopped; no automatic retry");
  } finally {
    if (client) {
      try {
        if (transaction) await client.query("ROLLBACK");
      } catch (error) {
        log.error({ code: "SMTP_DIRECT_TEST_FAILED",
          ...deliveryDiagnostic(deliveryFailure("db_rollback", error)) },
        "SMTP test rollback failed; no automatic retry");
      } finally {
        client.release();
      }
    }
  }
}
