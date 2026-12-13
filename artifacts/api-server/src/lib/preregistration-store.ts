import { pbkdf2, randomBytes, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import nodemailer from "nodemailer";
import { clerkClient } from "@clerk/express";
import pool from "./db";
import { invitationSmtpEnv, smtpConfig } from "./clerk-email/message";

const pbkdf2Async = promisify(pbkdf2);
const PBKDF2_ITERATIONS = 600_000;
const PBKDF2_KEYLEN = 32;

export interface PreregistrationRow {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  username: string;
  password_hash: string | null;
  plan: "standard" | "pro";
  phone: string;
  address: string;
  city: string;
  province: string;
  tax_code: string;
  vat_number: string;
  status: "pending" | "activated" | "rejected";
  activated_user_id: string | null;
  admin_notified_at: Date | null;
  reviewed_at: Date | null;
  created_at: Date;
}

export const PLAN_LABELS: Record<"standard" | "pro", { name: string; description: string }> = {
  standard: {
    name: "Standard",
    description: "Fino a 50 rilievi e 50 mappe di prescrizione interpolate",
  },
  pro: {
    name: "Pro",
    description: "Fino a 50 GB di dati di rilievi e mappe di prescrizione interpolate",
  },
};

export function preregistrationJson(row: PreregistrationRow) {
  return {
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    username: row.username,
    plan: row.plan,
    phone: row.phone,
    address: row.address,
    city: row.city,
    province: row.province,
    taxCode: row.tax_code,
    vatNumber: row.vat_number,
    status: row.status,
    activatedUserId: row.activated_user_id,
    adminNotifiedAt: row.admin_notified_at ? row.admin_notified_at.toISOString() : null,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * Generates a PBKDF2-SHA256 digest in Clerk's documented `pbkdf2_sha256` format:
 * `pbkdf2_sha256$<iterations>$<base64-salt>$<base64-hash>`.
 */
export async function hashPasswordForClerk(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await pbkdf2Async(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEYLEN, "sha256");
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${salt.toString("base64")}$${derived.toString("base64")}`;
}

export async function preregistrationStoreReady(
  query: (sql: string) => Promise<{ rows: Array<{ tbl: string | null }> }> = sql => pool.query(sql),
): Promise<boolean> {
  const { rows } = await query("SELECT to_regclass('public.user_preregistrations') AS tbl");
  return Boolean(rows[0]?.tbl);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export function buildAdminNotificationMail() {
  return {
    subject: "richiesta iscrizioneNITROCROP",
    text: "richiesta iscrizioneNITROCROP",
    html: "<p>richiesta iscrizioneNITROCROP</p>",
  };
}

export function buildUserActivationMail(
  row: Pick<PreregistrationRow, "first_name" | "last_name" | "email" | "username">,
  plan: "standard" | "pro",
  startsOn: string,
  loginUrl: string,
) {
  const planInfo = PLAN_LABELS[plan];
  const subject = sanitizeHeader("NitroCrop NDVI — Account e piano attivati");

  const text = [
    `Gentile ${row.first_name} ${row.last_name},`,
    "",
    "il tuo account NitroCrop NDVI è stato attivato dall'amministratore.",
    "",
    `Email di accesso: ${row.email}`,
    `Username: ${row.username}`,
    `Piano attivato: ${planInfo.name} — ${planInfo.description}`,
    `Decorrenza piano annuale: ${startsOn}`,
    "",
    `Puoi accedere subito con la tua email e la password scelta in fase di preiscrizione all'indirizzo:`,
    loginUrl,
    "",
    "Cordiali saluti,",
    "NitroCrop NDVI",
  ].join("\n");

  const html =
    `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:600px;margin:0 auto;color:#18231c;">` +
    `<h2 style="color:#1f3d2b;">Il tuo account NitroCrop NDVI è attivo</h2>` +
    `<p>Gentile <strong>${escapeHtml(row.first_name)} ${escapeHtml(row.last_name)}</strong>,</p>` +
    `<p>il tuo account e il piano selezionato sono stati confermati e attivati dall'amministratore.</p>` +
    `<div style="background:#fbf8f1;border:1px solid #d8cfba;border-radius:10px;padding:14px 16px;margin:16px 0;">` +
    `<p style="margin:4px 0;"><strong>Email di accesso:</strong> ${escapeHtml(row.email)}</p>` +
    `<p style="margin:4px 0;"><strong>Username:</strong> ${escapeHtml(row.username)}</p>` +
    `<p style="margin:4px 0;"><strong>Piano attivato:</strong> ${escapeHtml(planInfo.name)} — ${escapeHtml(planInfo.description)}</p>` +
    `<p style="margin:4px 0;"><strong>Decorrenza annuale:</strong> ${escapeHtml(startsOn)}</p>` +
    `</div>` +
    `<p>Puoi accedere subito con la tua email e la password scelta in fase di preiscrizione:</p>` +
    `<p style="margin:20px 0;"><a href="${escapeHtml(loginUrl)}" style="display:inline-block;background:#1f3d2b;color:#fbf8f1;text-decoration:none;padding:11px 22px;border-radius:999px;font-weight:600;">Accedi a NitroCrop NDVI</a></p>` +
    `</div>`;

  return { subject, text, html };
}

function resolveSmtpConfig(env: NodeJS.ProcessEnv) {
  const inviteEnv = invitationSmtpEnv(env);
  if (inviteEnv.SMTP_USER && inviteEnv.SMTP_PASS && inviteEnv.MAIL_FROM) {
    return smtpConfig(inviteEnv);
  }
  if (env.SMTP_HOST && env.SMTP_PORT && env.SMTP_USER && env.SMTP_PASS && env.MAIL_FROM) {
    return smtpConfig(env);
  }
  return null;
}

export async function sendTransactionalMail(
  to: string,
  subject: string,
  text: string,
  html: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ sent: boolean; reason?: string }> {
  const config = resolveSmtpConfig(env);
  if (!config) {
    return { sent: false, reason: "smtp_not_configured" };
  }
  const { from, ...options } = config;
  const domain = from.split("@")[1] || "nitrocrop.local";
  let transport: ReturnType<typeof nodemailer.createTransport> | undefined;
  try {
    transport = nodemailer.createTransport(options);
    const result = await transport.sendMail({
      from: { name: "NitroCrop NDVI", address: from },
      to: { name: "", address: to },
      envelope: { from, to: [to] },
      subject: sanitizeHeader(subject),
      text,
      html,
      messageId: `<nc-${randomUUID()}@${domain}>`,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    if (result.accepted.length !== 1 || result.rejected.length !== 0) {
      return { sent: false, reason: "not_accepted" };
    }
    return { sent: true };
  } finally {
    transport?.close();
  }
}

export const ADMIN_PREREGISTRATION_NOTIFY_EMAIL = "giuseppecillo87@gmail.com";

export async function resolveAdminNotificationEmails(): Promise<string[]> {
  return [ADMIN_PREREGISTRATION_NOTIFY_EMAIL];
}

function clerkErrors(err: unknown): Array<{ code?: string; meta?: { paramName?: string }; message?: string }> {
  if (!err || typeof err !== "object") return [];
  const list = (err as { errors?: unknown }).errors;
  return Array.isArray(list) ? list : [];
}

function isUsernameDisabledError(err: unknown): boolean {
  return clerkErrors(err).some(e => {
    const param = e.meta?.paramName;
    const code = e.code ?? "";
    return param === "username" && (code === "form_param_unknown" || code === "form_param_nil" || code.includes("disabled"));
  });
}

function isUsernameTakenError(err: unknown): boolean {
  return clerkErrors(err).some(e => e.meta?.paramName === "username" && e.code === "form_identifier_exists");
}

export async function createOrBindClerkUser(row: PreregistrationRow): Promise<string> {
  const existing = await clerkClient.users.getUserList({ emailAddress: [row.email], limit: 1 });
  if (existing.data.length > 0) {
    return existing.data[0].id;
  }
  if (!row.password_hash) {
    throw new Error("PASSWORD_HASH_MISSING");
  }
  const baseParams = {
    emailAddress: [row.email],
    firstName: row.first_name,
    lastName: row.last_name,
    passwordDigest: row.password_hash,
    passwordHasher: "pbkdf2_sha256" as const,
    skipPasswordChecks: true,
  };
  try {
    const created = await clerkClient.users.createUser({
      ...baseParams,
      username: row.username,
    });
    return created.id;
  } catch (err) {
    if (isUsernameDisabledError(err)) {
      const created = await clerkClient.users.createUser(baseParams);
      return created.id;
    }
    if (isUsernameTakenError(err)) {
      // Fall back to creating without Clerk username if Clerk instance enforces uniqueness across another account.
      const created = await clerkClient.users.createUser(baseParams);
      return created.id;
    }
    throw err;
  }
}
