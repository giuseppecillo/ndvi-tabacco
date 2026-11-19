import { createHash } from "node:crypto";
import { z } from "zod";
import { ReceiveClerkEmailBody } from "@workspace/api-zod";

// Verified against Clerk's official webhook specification and installed SDK.
export const CLERK_EMAIL_EVENT = "email.created";
const address = z.string().email().max(320).refine(value => !/[\r\n]/.test(value));
const email = z.object({
  id: z.string().regex(/^ema_[A-Za-z0-9_-]+$/).max(200),
  object: z.literal("email"),
  slug: z.string().min(1).max(200).nullable().optional(),
  delivered_by_clerk: z.literal(false),
  to_email_address: address,
  subject: z.string().min(1).max(998).refine(value => !/[\r\n]/.test(value)),
  body: z.string().optional(),
  body_plain: z.string().nullable().optional(),
}).refine(value => Boolean(value.body || value.body_plain));

export type ClerkEmailMessage = z.infer<typeof email>;

// Match Clerk's template identifier, never the translated subject or HTML.
export function isInvitationEmail(message: ClerkEmailMessage): boolean {
  if (!message.slug) throw new Error("EMAIL_TEMPLATE_REQUIRED");
  return message.slug === "invitation";
}

export function invitationSmtpEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // No fallback to the authentication mailbox if invitation credentials are absent.
  return {
    SMTP_HOST: env.SMTP_HOST,
    SMTP_PORT: env.SMTP_PORT,
    SMTP_USER: env.SMTP_USER_INVITO,
    SMTP_PASS: env.SMTP_PASS_INVITO,
    MAIL_FROM: env.MAIL_FROM_INVITO,
  };
}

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
  detail: "required_field" | "nonempty_required" | "surrounding_whitespace"
    | "line_break_not_allowed" | "quotes_not_allowed" | "hostname_only_no_protocol"
    | "hostname_only_no_port" | "hostname_only_no_path" | "hostname_characters"
    | "port_must_be_465" | "email_only_no_display_name" | "single_email_required"
    | "email_format" | "invalid_format";
};

function configurationDetail(
  field: ConfigurationField, value: string | undefined,
): ConfigurationIssue["detail"] {
  if (value === undefined) return "required_field";
  if (value === "") return "nonempty_required";
  // Never inspect password/user structure. Nonempty credentials are opaque;
  // local validation cannot establish whether Aruba will accept them.
  if (field === "SMTP_PASS" || field === "SMTP_USER") return "invalid_format";
  if (/[\r\n]/.test(value)) return "line_break_not_allowed";
  if (value !== value.trim()) return "surrounding_whitespace";
  if (/^["']|["']$/.test(value)) return "quotes_not_allowed";
  if (field === "SMTP_PORT") return "port_must_be_465";
  if (field === "SMTP_HOST") {
    if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)) return "hostname_only_no_protocol";
    if (value.includes(":")) return "hostname_only_no_port";
    if (/[/?#]/.test(value)) return "hostname_only_no_path";
    return "hostname_characters";
  }
  if (/[<>]/.test(value)) return "email_only_no_display_name";
  if (/[,;]/.test(value)) return "single_email_required";
  return "email_format";
}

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
    return [{ field, reason, detail: configurationDetail(field, env[field]) }];
  });
}

export function smtpTestConfigurationReport(env: NodeJS.ProcessEnv) {
  const issues = smtpTestConfigurationIssues(env);
  return (Object.keys(smtpTestSettings.shape) as ConfigurationField[]).map(field => {
    const issue = issues.find(item => item.field === field);
    return issue
      ? { ...issue, status: "invalid" as const }
      : { field, status: field === "SMTP_USER" || field === "SMTP_PASS"
        ? "present_not_authenticated" as const : "format_valid" as const };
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
