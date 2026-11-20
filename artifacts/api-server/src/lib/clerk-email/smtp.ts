import nodemailer from "nodemailer";
import { smtpConfig, type ClerkEmailMessage } from "./message";
import { deliveryFailure, EmailDeliveryFailure } from "./diagnostics";

export function originalMail(message: ClerkEmailMessage, from: string) {
  return {
    from: { name: "", address: from },
    to: { name: "", address: message.to_email_address },
    envelope: { from, to: [message.to_email_address] },
    subject: message.subject,
    html: message.body || undefined,
    text: message.body_plain || undefined,
    messageId: `<clerk-${message.id}@${from.split("@")[1]}>`,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

export async function sendClerkEmail(message: ClerkEmailMessage, env = process.env): Promise<void> {
  let config: ReturnType<typeof smtpConfig>;
  try {
    config = smtpConfig(env);
  } catch (error) {
    throw deliveryFailure("smtp_config", error);
  }
  const { from, ...options } = config;
  let transport: ReturnType<typeof nodemailer.createTransport> | undefined;
  try {
    transport = nodemailer.createTransport(options);
    // Address objects avoid recipient-list injection. Message-ID stays stable
    // across Svix retries, though SMTP cannot guarantee deduplication.
    const result = await transport.sendMail(originalMail(message, from));
    if (result.accepted.length !== 1 || result.rejected.length !== 0) {
      throw new EmailDeliveryFailure("smtp_send", "not_accepted");
    }
  } catch (error) {
    throw deliveryFailure("smtp_send", error);
  } finally {
    transport?.close();
  }
}

// Operator-only test: same configuration and originalMail builder as the mailer,
// but explicitly verifies TLS/authentication before a single sendMail call.
export interface SmtpTestTransport {
  verify(): Promise<unknown>;
  sendMail(mail: ReturnType<typeof originalMail>): Promise<{ accepted: unknown[]; rejected: unknown[] }>;
  close(): void;
}

export async function verifyAndSendSmtpTest(
  message: ClerkEmailMessage,
  env: NodeJS.ProcessEnv,
  verified: () => void,
  factory: (options: Omit<ReturnType<typeof smtpConfig>, "from">) => SmtpTestTransport =
    options => nodemailer.createTransport(options),
) {
  let config: ReturnType<typeof smtpConfig>;
  try {
    config = smtpConfig(env);
  } catch (error) {
    throw deliveryFailure("smtp_config", error);
  }
  const { from, ...options } = config;
  let transport: SmtpTestTransport | undefined;
  let stage: "smtp_verify" | "smtp_send" = "smtp_verify";
  // Local, fixed header: never log a message ID supplied by a remote server.
  const messageId = message.id === "ema_direct_smtp_invito_v2"
    ? "<nitrocrop-smtp-invito-v2@nitrocrop.taurusagsolution.com>"
    : message.id === "ema_direct_smtp_invito_v1"
    ? "<nitrocrop-smtp-invito-v1@nitrocrop.taurusagsolution.com>"
    : message.id === "ema_direct_smtp_password_notice_v1"
      ? "<nitrocrop-smtp-password-notice-v1@nitrocrop.taurusagsolution.com>"
      : "<nitrocrop-smtp-aruba-v5@nitrocrop.taurusagsolution.com>";
  try {
    transport = factory(options);
    if (await transport.verify() !== true) {
      throw new EmailDeliveryFailure("smtp_verify", "verification_not_confirmed");
    }
    verified();
    stage = "smtp_send";
    const result = await transport.sendMail({ ...originalMail(message, from), messageId });
    const summary = {
      acceptedCount: result.accepted.length,
      rejectedCount: result.rejected.length,
      messageId,
    };
    if (summary.acceptedCount !== 1 || summary.rejectedCount !== 0) {
      throw new EmailDeliveryFailure("smtp_send", "not_accepted", undefined, {
        acceptedCount: summary.acceptedCount, rejectedCount: summary.rejectedCount,
      });
    }
    return summary;
  } catch (error) {
    throw deliveryFailure(stage, error);
  } finally {
    transport?.close();
  }
}
