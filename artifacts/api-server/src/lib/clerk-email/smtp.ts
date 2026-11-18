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
