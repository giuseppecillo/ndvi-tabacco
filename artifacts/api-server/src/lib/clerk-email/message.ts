import { createHash } from "node:crypto";
import { z } from "zod";
import { ReceiveClerkEmailBody } from "@workspace/api-zod";

// Verified against Clerk's official webhook specification and installed SDK.
export const CLERK_EMAIL_EVENT = "email.created";
const address = z.string().email().max(320).refine(value => !/[\r\n]/.test(value));
const email = z.object({
  id: z.string().regex(/^ema_[A-Za-z0-9_-]+$/).max(200),
  object: z.literal("email"),
  delivered_by_clerk: z.literal(false),
  to_email_address: address,
  subject: z.string().min(1).max(998).refine(value => !/[\r\n]/.test(value)),
  body: z.string().optional(),
  body_plain: z.string().nullable().optional(),
}).refine(value => Boolean(value.body || value.body_plain));

export type ClerkEmailMessage = z.infer<typeof email>;

export function parseEmailEvent(value: unknown): ClerkEmailMessage | null {
  const event = ReceiveClerkEmailBody.parse(value);
  if (event.type !== CLERK_EMAIL_EVENT) return null;
  if (event.data.delivered_by_clerk === true) return null;
  // Missing delivered_by_clerk must never be treated as false.
  return email.parse(event.data);
}

export function messageFingerprint(message: ClerkEmailMessage): string {
  return createHash("sha256").update(JSON.stringify([
    message.to_email_address, message.subject, message.body ?? null,
    message.body_plain ?? null,
  ])).digest("hex");
}

const smtpSettings = z.object({
  SMTP_HOST: z.string().min(1).regex(/^[A-Za-z0-9.-]+$/),
  SMTP_PORT: z.literal("465"),
  SMTP_USER: z.string().min(1),
  SMTP_PASS: z.string().min(1),
  MAIL_FROM: address,
});
const smtpTestSettings = smtpSettings.extend({
  NITROCROP_SMTP_TEST_TO: z.string().email().refine(value => !/[\r\n]/.test(value)),
});
type ConfigurationField = keyof z.infer<typeof smtpTestSettings>;
type ConfigurationIssue = {
  field: ConfigurationField;
  reason: "missing" | "empty" | "invalid_format" | "invalid_value";
};

// Project only known field names and fixed categories. Never return Zod issues,
// messages, inputs, lengths or exception objects, which may contain Secrets.
export function smtpTestConfigurationIssues(env: NodeJS.ProcessEnv): ConfigurationIssue[] {
  const result = smtpTestSettings.safeParse(env);
  if (result.success) return [];
  const fields = Object.keys(smtpTestSettings.shape) as ConfigurationField[];
  return fields.flatMap(field => {
    if (!result.error.issues.some(issue => issue.path[0] === field)) return [];
    const reason = env[field] === undefined ? "missing"
      : env[field] === "" ? "empty"
      : field === "SMTP_PORT" ? "invalid_value" : "invalid_format";
    return [{ field, reason }];
  });
}

export function smtpConfig(env: NodeJS.ProcessEnv) {
  const config = smtpSettings.parse(env);
  return {
    host: config.SMTP_HOST,
    port: 465,
    secure: true as const,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS },
    tls: { rejectUnauthorized: true, servername: config.SMTP_HOST, minVersion: "TLSv1.2" as const },
    connectionTimeout: 3000,
    greetingTimeout: 3000,
    socketTimeout: 5000,
    logger: false as const,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
    from: config.MAIL_FROM,
  };
}
