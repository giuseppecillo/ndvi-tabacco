import { Router } from "express";
import { randomUUID } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import {
  SubmitPreregistrationBody,
  ActivatePreregistrationBody,
} from "@workspace/api-zod";
import pool from "../lib/db";
import { audit } from "../lib/security-db";
import { accountJson } from "../lib/account-actions";
import { requireAccount, requireAdmin, type LocalAccount } from "../middlewares/access";
import { annualExpiry, PlanError } from "../lib/plan-model";
import { planStoreReady, writePlan } from "../lib/plan-store";
import {
  buildAdminNotificationMail,
  buildUserActivationMail,
  createOrBindClerkUser,
  hashPasswordForClerk,
  preregistrationJson,
  preregistrationStoreReady,
  resolveAdminNotificationEmails,
  sendTransactionalMail,
  type PreregistrationRow,
} from "../lib/preregistration-store";

const router = Router();

const preregisterLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Troppe richieste di preiscrizione. Attendi qualche minuto e riprova." },
});

const adminActionLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (_req, res) => res.locals.account.id,
  message: { error: "Troppe richieste. Attendi qualche minuto." },
});

const USERNAME_RE = /^[A-Za-z0-9_-]{4,64}$/;

router.post("/auth/preregister", preregisterLimit, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const parsed = SubmitPreregistrationBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Compila tutti i campi obbligatori con dati validi." });
  }
  const d = parsed.data;
  const firstName = d.firstName.trim();
  const lastName = d.lastName.trim();
  const email = d.email.trim().toLowerCase();
  const username = d.username.trim();
  const phone = d.phone.trim();
  const address = d.address.trim();
  const city = d.city.trim();
  const province = d.province.trim().toUpperCase();
  const taxCode = d.taxCode.trim().toUpperCase();
  const vatNumber = (d.vatNumber ?? "").trim();

  if (!firstName || !lastName || !phone || !address || !city || !province || !taxCode) {
    return res.status(400).json({ error: "Compila tutti i campi obbligatori." });
  }
  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({
      error: "Lo username deve contenere da 4 a 64 caratteri (lettere, numeri, trattino o underscore, senza spazi).",
    });
  }
  if (d.password !== d.confirmPassword) {
    return res.status(400).json({ error: "Le password inserite non coincidono." });
  }
  if (d.password.length < 8) {
    return res.status(400).json({ error: "La password deve contenere almeno 8 caratteri." });
  }

  if (!(await preregistrationStoreReady())) {
    return res.status(503).json({
      error: "Il modulo di preiscrizione richiede l’aggiornamento autorizzato del database.",
      code: "PREREGISTRATION_STORE_NOT_READY",
    });
  }

  const existingUser = await pool.query("SELECT id FROM app_users WHERE lower(email)=$1", [email]);
  if (existingUser.rowCount) {
    return res.status(409).json({
      error: "Esiste già un account associato a questa email. Accedi dalla schermata di login.",
    });
  }

  const existingPending = await pool.query(
    "SELECT email, username FROM user_preregistrations WHERE status='pending' AND (lower(email)=$1 OR lower(username)=$2)",
    [email, username.toLowerCase()],
  );
  if (existingPending.rowCount) {
    const clash = existingPending.rows[0];
    if (String(clash.email).toLowerCase() === email) {
      return res.status(409).json({
        error: "Esiste già una richiesta di preiscrizione in attesa per questa email.",
      });
    }
    return res.status(409).json({
      error: "Questo username è già impegnato in un’altra richiesta di preiscrizione. Scegline un altro.",
    });
  }

  const passwordHash = await hashPasswordForClerk(d.password);
  const id = randomUUID();
  let saved: PreregistrationRow;
  try {
    const { rows } = await pool.query<PreregistrationRow>(
      `INSERT INTO user_preregistrations (
         id, first_name, last_name, email, username, password_hash,
         plan, phone, address, city, province, tax_code, vat_number
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING *`,
      [id, firstName, lastName, email, username, passwordHash, d.plan, phone, address, city, province, taxCode, vatNumber],
    );
    saved = rows[0];
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "23505") {
      return res.status(409).json({ error: "Esiste già una preiscrizione in attesa con questa email o username." });
    }
    req.log.error("Preregistration insert failed");
    return res.status(503).json({ error: "Impossibile registrare la richiesta. Riprova tra poco." });
  }

  await audit(null, saved.id, "user_preregistered");

  let adminNotified = false;
  try {
    const recipients = await resolveAdminNotificationEmails();
    if (recipients.length > 0) {
      const mail = buildAdminNotificationMail(saved);
      for (const recipient of recipients) {
        const result = await sendTransactionalMail(recipient, mail.subject, mail.text, mail.html);
        if (result.sent) adminNotified = true;
      }
      if (adminNotified) {
        await pool.query("UPDATE user_preregistrations SET admin_notified_at=now() WHERE id=$1", [saved.id]);
      }
    }
  } catch {
    req.log.error("Admin notification email failed for preregistration");
  }

  return res.status(201).json({
    id: saved.id,
    email: saved.email,
    adminNotified,
    message:
      "Richiesta di preiscrizione inviata. L’amministratore ha ricevuto i tuoi dati e ti informerà via email quando l’account sarà attivato.",
  });
});

router.get("/admin/preregistrations", requireAccount, requireAdmin, async (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!(await preregistrationStoreReady())) {
    return res.json([]);
  }
  const { rows } = await pool.query<PreregistrationRow>(
    `SELECT * FROM user_preregistrations
     ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, created_at DESC
     LIMIT 200`,
  );
  return res.json(rows.map(preregistrationJson));
});

router.post("/admin/preregistrations/:id/activate", requireAccount, requireAdmin, adminActionLimit, async (req, res) => {
  const parsed = ActivatePreregistrationBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Seleziona un piano valido e una data di inizio (AAAA-MM-GG)." });
  }
  if (!(await preregistrationStoreReady()) || !(await planStoreReady())) {
    return res.status(503).json({
      error: "L’attivazione richiede l’aggiornamento autorizzato del database.",
      code: "PLAN_STORE_NOT_READY",
    });
  }

  const preregId = String(req.params.id);
  const { rows } = await pool.query<PreregistrationRow>(
    "SELECT * FROM user_preregistrations WHERE id=$1",
    [preregId],
  );
  const prereg = rows[0];
  if (!prereg) {
    return res.status(404).json({ error: "Richiesta di preiscrizione non trovata." });
  }
  if (prereg.status !== "pending") {
    return res.status(409).json({ error: "Questa richiesta è già stata gestita." });
  }

  const existingAppUser = await pool.query("SELECT id FROM app_users WHERE lower(email)=$1", [prereg.email]);
  if (existingAppUser.rowCount) {
    return res.status(409).json({ error: "Esiste già un utente autorizzato con questa email." });
  }

  let clerkUserId: string;
  try {
    clerkUserId = await createOrBindClerkUser(prereg);
  } catch (err) {
    req.log.error({ err }, "Clerk user creation failed during preregistration activation");
    return res.status(502).json({
      error: "Creazione delle credenziali di accesso non riuscita. Riprova tra poco.",
    });
  }

  let account: LocalAccount;
  const client = await pool.connect();
  try {
    const userId = randomUUID();
    const expires = annualExpiry(parsed.data.startsOn);
    const fullName = `${prereg.first_name} ${prereg.last_name}`.trim();
    await client.query("BEGIN");
    const locked = await client.query<PreregistrationRow>(
      "SELECT * FROM user_preregistrations WHERE id=$1 AND status='pending' FOR UPDATE",
      [prereg.id],
    );
    if (!locked.rowCount) {
      throw new PlanError("ALREADY_HANDLED", "Questa richiesta è già stata gestita.", 409);
    }
    const inserted = await client.query<LocalAccount>(
      `INSERT INTO app_users(id, clerk_user_id, email, name, status, subscription_expires_at)
       VALUES($1,$2,$3,$4,'active',$5)
       ON CONFLICT(email) DO NOTHING
       RETURNING *`,
      [userId, clerkUserId, prereg.email, fullName, expires],
    );
    if (!inserted.rows[0]) {
      throw new PlanError("USER_EXISTS", "Esiste già un utente con questa email.", 409);
    }
    await writePlan(
      userId,
      {
        plan: parsed.data.plan,
        startsOn: parsed.data.startsOn,
        renew: false,
        expectedPeriodId: null,
        requestId: randomUUID(),
      },
      client,
    );
    await client.query(
      `UPDATE user_preregistrations
       SET status='activated', activated_user_id=$2, password_hash=NULL, reviewed_at=now()
       WHERE id=$1`,
      [prereg.id, userId],
    );
    account = (await client.query<LocalAccount>("SELECT * FROM app_users WHERE id=$1", [userId])).rows[0];
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if (error instanceof PlanError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    req.log.error("Preregistration activation transaction failed");
    return res.status(503).json({ error: "Attivazione dell’utente e del piano non riuscita." });
  } finally {
    client.release();
  }

  await audit(res.locals.account.id, account.id, "preregistration_activated");

  let emailSent = false;
  try {
    const loginUrl = `${res.locals.siteOrigin}/sign-in`;
    const mail = buildUserActivationMail(prereg, parsed.data.plan, parsed.data.startsOn, loginUrl);
    const result = await sendTransactionalMail(prereg.email, mail.subject, mail.text, mail.html);
    emailSent = result.sent;
  } catch {
    req.log.error("User activation confirmation email failed");
  }

  return res.json({
    account: accountJson(account),
    emailSent,
    message: emailSent
      ? `Account attivato per ${account.email} e conferma inviata via email.`
      : `Account attivato per ${account.email}. L’utente può accedere subito con email e password (email di conferma non inviata: verifica SMTP).`,
  });
});

router.post("/admin/preregistrations/:id/reject", requireAccount, requireAdmin, adminActionLimit, async (req, res) => {
  if (!(await preregistrationStoreReady())) {
    return res.status(503).json({ error: "Archivio preiscrizioni non disponibile." });
  }
  const preregId = String(req.params.id);
  const { rows } = await pool.query<PreregistrationRow>(
    `UPDATE user_preregistrations
     SET status='rejected', password_hash=NULL, reviewed_at=now()
     WHERE id=$1 AND status='pending'
     RETURNING *`,
    [preregId],
  );
  if (!rows[0]) {
    return res.status(404).json({ error: "Richiesta non trovata o già gestita." });
  }
  await audit(res.locals.account.id, preregId, "preregistration_rejected");
  return res.json({ message: `Richiesta di ${rows[0].first_name} ${rows[0].last_name} respinta.` });
});

export default router;
