/**
 * Operator-only CLI, not imported by the API. No public send endpoint.
 * Execute only after the owner supplies/authorizes the destination.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sendClerkEmail } from "../lib/clerk-email/smtp";
import { logger } from "../lib/logger";

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args[0] !== "--to" || args[2] !== "--send") {
    throw new Error("Use --to <authorized-address> --send");
  }
  const to = z.string().email().parse(args[1]);
  await sendClerkEmail({
    id: `ema_smtp_test_${randomUUID().replaceAll("-", "")}`,
    object: "email",
    delivered_by_clerk: false,
    to_email_address: to,
    subject: "NitroCrop NDVI - Test SMTP autorizzato",
    body_plain: "Messaggio di collaudo SMTP Aruba. Non contiene codici o link di autenticazione.",
  });
  logger.info({ code: "SMTP_TEST_ACCEPTED" }, "SMTP test accepted; check recipient inbox manually");
}

main().catch(() => {
  logger.error({ code: "SMTP_TEST_FAILED" }, "SMTP test failed; credentials and server response withheld");
  process.exitCode = 1;
});
