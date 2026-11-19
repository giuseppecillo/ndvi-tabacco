import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import type { Pool, PoolClient } from "pg";
import { Webhook } from "svix";
import { createClerkEmailRouter } from "./clerk-email";
import { PostgresEmailReceiptStore } from "../lib/clerk-email/store";
import { messageFingerprint, parseEmailEvent, smtpConfig, invitationSmtpEnv, isInvitationEmail } from "../lib/clerk-email/message";
import { originalMail, sendClerkEmail } from "../lib/clerk-email/smtp";
import { deliveryDiagnostic, deliveryFailure } from "../lib/clerk-email/diagnostics";
import { readFileSync } from "node:fs";
import path from "node:path";

// Public, synthetic fixtures only. No DB/environment credentials are imported.
const secret = `whsec_${Buffer.from("synthetic-offline-signing-secret-32").toString("base64")}`;
const fixture = {
  type: "email.created",
  object: "event",
  data: {
    object: "email", id: "ema_synthetic_1", delivered_by_clerk: false,
    to_email_address: "qa@example.test", subject: "Original synthetic subject",
    body: "<p>Original synthetic content</p>", body_plain: "Original synthetic content",
  },
};
type Row = { payload_hash: string; status: string; attempts: number };

/** Transaction/lock model for offline SQL-adapter tests; not a live PostgreSQL test. */
class FakeDatabase {
  row: Row | undefined;
  locked = false;
  commits = 0;
  releases = 0;
  failUpdate = false;
  failCommit = false;
  failAt: string | undefined;
  errorCode = "42501";
  queries: string[] = [];
  pool(): Pick<Pool, "connect"> {
    return { connect: async () => {
      let before: Row | undefined;
      let owns = false;
      return {
        query: async (sql: string, args?: unknown[]) => {
          this.queries.push(sql);
          if (this.failAt && sql.startsWith(this.failAt)) {
            throw Object.assign(new Error("PRIVATE database detail"), {
              code: this.errorCode, detail: "PRIVATE query and data",
            });
          }
          if (sql === "BEGIN") before = this.row && { ...this.row };
          if (sql.includes("INSERT INTO")) {
            if (this.locked && !owns) throw new Error("55P03");
            owns = this.locked = true;
            this.row ??= { payload_hash: String(args?.[1]), status: "pending", attempts: 0 };
          }
          if (sql.startsWith("SELECT")) return { rows: this.row ? [{ ...this.row }] : [] };
          if (sql.includes("UPDATE clerk_mail.deliveries")) {
            if (this.failUpdate) throw new Error("Synthetic DB failure");
            this.row!.attempts++;
            if (sql.includes("status='sent'")) this.row!.status = "sent";
          }
          if (sql === "COMMIT") {
            if (this.failCommit) throw new Error("Synthetic commit failure");
            this.commits++;
            if (owns) this.locked = false;
          }
          if (sql === "ROLLBACK" && owns) { this.row = before; this.locked = false; }
          return { rows: [] };
        },
        release: () => { this.releases++; },
      } as unknown as PoolClient;
    } } as Pick<Pool, "connect">;
  }
}

async function withEndpoint(
  db: FakeDatabase,
  send: (message: NonNullable<ReturnType<typeof parseEmailEvent>>) => Promise<void>,
  action: (post: (body?: unknown, headers?: Record<string, string>, raw?: string) => Promise<Response>) => Promise<void>,
  signingSecret: () => string | undefined = () => secret,
  logs?: unknown[],
  invitation = false,
) {
  const app = express();
  if (logs) app.use((req, _res, next) => {
    req.log = { warn: (fields: unknown) => { logs.push(fields); } } as unknown as typeof req.log;
    next();
  });
  app.use(createClerkEmailRouter({
    signingSecret, store: new PostgresEmailReceiptStore(db.pool()), send,
    ...(invitation ? {
      path: "/api/webhooks/clerk-email-invito" as const,
      accepts: isInvitationEmail,
    } : {}),
  }));
  // Proves the webhook terminates before user-session/origin middleware.
  app.use((_req, res) => { res.status(401).end(); });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  try {
    await action(async (body = fixture, headers, raw) => {
      const payload = raw ?? JSON.stringify(body);
      const timestamp = new Date();
      const id = "msg_synthetic";
      return fetch(`http://127.0.0.1:${port}/api/webhooks/${invitation ? "clerk-email-invito" : "clerk-email"}`, {
        method: "POST", body: payload,
        headers: {
          "content-type": "application/json", "svix-id": id,
          "svix-timestamp": String(Math.floor(timestamp.getTime() / 1000)),
          "svix-signature": new Webhook(secret).sign(id, timestamp, payload),
          ...headers,
        },
      });
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
}

test("missing, invalid, expired and body-tampered signatures are rejected before DB/SMTP", async () => {
  const db = new FakeDatabase();
  await withEndpoint(db, async () => { assert.fail("SMTP must not run"); }, async post => {
    const cases: Record<string, string>[] = [
      { "svix-signature": "" }, { "svix-signature": "v1,invalid" },
      { "svix-timestamp": "1" },
      { "svix-signature": new Webhook(secret).sign("msg_synthetic", new Date(), JSON.stringify(fixture) + " ") },
    ];
    for (const headers of cases) assert.equal((await post(fixture, headers)).status, 401);
  });
  assert.equal(db.queries.length, 0);
});

test("invitation endpoint verifies signatures, filters templates and deduplicates retries", async () => {
  const db = new FakeDatabase(); let sent = 0;
  const invite = { ...fixture, data: { ...fixture.data, slug: "invitation" } };
  await withEndpoint(db, async message => {
    assert.equal(message.slug, "invitation"); sent++;
  }, async post => {
    assert.equal((await post(invite, { "svix-signature": "" })).status, 401);
    assert.equal((await post({ ...fixture, data: { ...fixture.data, slug: "reset_password_code" } })).status, 204);
    assert.equal((await post(fixture)).status, 400);
    assert.equal(db.queries.length, 0);
    assert.equal((await post({ ...invite, data: { ...invite.data, delivered_by_clerk: true } })).status, 204);
    assert.equal((await post(invite)).status, 204);
    assert.equal((await post(invite)).status, 204);
  }, () => secret, undefined, true);
  assert.equal(sent, 1);
});

test("invitation endpoint requires its own signing secret and retries SMTP failures", async () => {
  const db = new FakeDatabase();
  const invite = { ...fixture, data: { ...fixture.data, slug: "invitation" } };
  await withEndpoint(db, async () => assert.fail(), async post => {
    assert.equal((await post(invite)).status, 503);
  }, () => undefined, undefined, true);
  let attempts = 0;
  await withEndpoint(db, async () => {
    if (++attempts === 1) throw new Error("PRIVATE");
  }, async post => {
    assert.equal((await post(invite)).status, 503);
    assert.equal((await post(invite)).status, 204);
  }, () => secret, undefined, true);
  assert.equal(attempts, 2);
});

test("invitation SMTP uses only dedicated credentials and sender, with TLS verified", () => {
  const env = {
    SMTP_HOST: "smtp.example.test", SMTP_PORT: "465",
    SMTP_USER: "ordinary@example.test", SMTP_PASS: "ordinary-password",
    MAIL_FROM: "ordinary@example.test",
    SMTP_USER_INVITO: "invites@example.test", SMTP_PASS_INVITO: "invitation-password",
    MAIL_FROM_INVITO: "invitation-sender@example.test",
  };
  const config = smtpConfig(invitationSmtpEnv(env));
  assert.deepEqual(config.auth, { user: env.SMTP_USER_INVITO, pass: env.SMTP_PASS_INVITO });
  assert.equal(config.from, env.MAIL_FROM_INVITO);
  const mail = originalMail(parseEmailEvent(fixture)!, config.from);
  assert.equal(mail.from.address, env.MAIL_FROM_INVITO);
  assert.equal(mail.envelope.from, env.MAIL_FROM_INVITO);
  assert.equal(config.port, 465); assert.equal(config.tls.rejectUnauthorized, true);
  assert.equal(config.tls.servername, env.SMTP_HOST);
  assert.throws(() => smtpConfig(invitationSmtpEnv({ ...env, SMTP_USER_INVITO: undefined })));
  assert.throws(() => smtpConfig(invitationSmtpEnv({ ...env, SMTP_PASS_INVITO: undefined })));
  for (const from of [undefined, "", "invalid", "sender@example.test\r\nBcc: other@example.test"]) {
    assert.throws(() => smtpConfig(invitationSmtpEnv({ ...env, MAIL_FROM_INVITO: from })));
  }
  assert.throws(() => isInvitationEmail(parseEmailEvent(fixture)!));
  assert.equal(isInvitationEmail(parseEmailEvent({ ...fixture, data: { ...fixture.data, slug: "reset_password_code" } })!), false);
});

test("raw signed bytes, including whitespace, are verified before JSON parsing without a session", async () => {
  const db = new FakeDatabase(); let sent = 0;
  await withEndpoint(db, async message => { assert.deepEqual(message, fixture.data); sent++; }, async post => {
    assert.equal((await post(fixture, undefined, JSON.stringify(fixture, null, 2))).status, 204);
  });
  assert.equal(sent, 1); assert.equal(db.row?.status, "sent");
});

test("Clerk-managed messages and other signed events are ignored without writes", async () => {
  const db = new FakeDatabase();
  await withEndpoint(db, async () => { assert.fail("SMTP must not run"); }, async post => {
    assert.equal((await post({ ...fixture, data: { delivered_by_clerk: true } })).status, 204);
    assert.equal((await post({ type: "emails.created", data: {} })).status, 204);
    assert.equal((await post({ type: "user.created", data: {} })).status, 204);
  });
  assert.equal(db.queries.length, 0);
});

test("missing flag, invalid recipient, absent content and header injection fail closed", async () => {
  const db = new FakeDatabase();
  await withEndpoint(db, async () => { assert.fail("SMTP must not run"); }, async post => {
    for (const changes of [
      { delivered_by_clerk: undefined },
      { to_email_address: "qa@example.test,other@example.test" },
      { body: "", body_plain: null },
      { subject: "Subject\r\nBcc: bad@example.test" },
    ]) assert.equal((await post({ ...fixture, data: { ...fixture.data, ...changes } })).status, 400);
  });
  assert.equal(db.queries.length, 0);
});

test("duplicates are suppressed after receipt-store and HTTP-server recreation", async () => {
  const db = new FakeDatabase(); let sent = 0;
  const send = async () => { sent++; };
  await withEndpoint(db, send, async post => { assert.equal((await post()).status, 204); });
  await withEndpoint(db, send, async post => { assert.equal((await post()).status, 204); });
  assert.equal(sent, 1); assert.equal(db.releases, 2);
});

test("SMTP errors persist retry metadata and return 503, then retry succeeds", async () => {
  const db = new FakeDatabase(); let attempts = 0;
  await withEndpoint(db, async () => {
    if (++attempts === 1) throw new Error("Synthetic server response MUST NOT LEAK");
  }, async post => {
    const failed = await post();
    assert.equal(failed.status, 503); assert.equal(await failed.text(), "");
    assert.equal(db.row?.status, "pending"); assert.equal(db.row?.attempts, 1);
    assert.equal((await post()).status, 204);
  });
  assert.equal(db.row?.status, "sent"); assert.equal(db.row?.attempts, 2);
});

test("concurrent retry cannot send a second email or acknowledge prematurely", async () => {
  const db = new FakeDatabase();
  let release!: () => void; let started!: () => void; let sent = 0;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  await withEndpoint(db, async () => { sent++; started(); await barrier; }, async post => {
    const first = post();
    try {
      await Promise.race([entered, new Promise((_, reject) => {
        setTimeout(() => reject(new Error("Synthetic send never started")), 2000).unref();
      })]);
      assert.equal((await post()).status, 503);
      assert.equal(db.commits, 0);
    } finally { release(); }
    assert.equal((await first).status, 204);
  });
  assert.equal(sent, 1);
});

test("same email id with changed content is rejected rather than sent again", async () => {
  const db = new FakeDatabase(); let sent = 0;
  await withEndpoint(db, async () => { sent++; }, async post => {
    assert.equal((await post()).status, 204);
    assert.equal((await post({ ...fixture, data: { ...fixture.data, subject: "Changed" } })).status, 503);
  });
  assert.equal(sent, 1);
});

test("missing signing secret and database failure never acknowledge delivery", async () => {
  const db = new FakeDatabase();
  await withEndpoint(db, async () => { assert.fail(); }, async post => {
    assert.equal((await post()).status, 503);
  }, () => undefined);
  db.failUpdate = true;
  await withEndpoint(db, async () => {}, async post => {
    assert.equal((await post()).status, 503);
  });
  assert.equal(db.row, undefined); assert.equal(db.releases, 1);
});

test("commit failure after SMTP acceptance is not acknowledged", async () => {
  const db = new FakeDatabase(); db.failCommit = true;
  await withEndpoint(db, async () => {}, async post => {
    assert.equal((await post()).status, 503);
  });
  assert.equal(db.row, undefined); assert.equal(db.releases, 1);
});

test("body size, compression and media type are restricted", async () => {
  const db = new FakeDatabase();
  await withEndpoint(db, async () => { assert.fail(); }, async post => {
    assert.equal((await post({}, undefined, "x".repeat(270_000))).status, 413);
    assert.equal((await post({}, { "content-type": "text/plain" })).status, 415);
    assert.equal((await post({}, { "content-encoding": "gzip" })).status, 415);
    assert.equal((await post({}, undefined, "{invalid-json")).status, 400);
  });
  assert.equal(db.queries.length, 0);
});

test("SMTP configuration mandates TLS465 and certificate/hostname verification; original content preserved", () => {
  const env = {
    SMTP_HOST: "smtp.example.test", SMTP_PORT: "465", SMTP_USER: "synthetic",
    SMTP_PASS: "synthetic-fixture", MAIL_FROM: "sender@example.test",
  };
  const config = smtpConfig(env);
  assert.equal(config.secure, true); assert.equal(config.port, 465);
  assert.equal(config.tls.rejectUnauthorized, true);
  assert.equal(config.tls.servername, env.SMTP_HOST); assert.equal(config.logger, false);
  assert.throws(() => smtpConfig({ ...env, SMTP_PORT: "587" }));
  assert.throws(() => smtpConfig({ ...env, SMTP_PASS: "" }));
  assert.throws(() => smtpConfig({ ...env, MAIL_FROM: "sender@example.test\r\nBcc: x@example.test" }));
  const message = parseEmailEvent(fixture)!;
  const mail = originalMail(message, env.MAIL_FROM);
  assert.equal(mail.subject, fixture.data.subject);
  assert.equal(mail.html, fixture.data.body); assert.equal(mail.text, fixture.data.body_plain);
  assert.deepEqual(mail.envelope.to, [fixture.data.to_email_address]);
  assert.equal(mail.envelope.from, env.MAIL_FROM);
  assert.equal(mail.disableFileAccess, true); assert.equal(mail.disableUrlAccess, true);
  assert.equal(mail.messageId, originalMail(message, env.MAIL_FROM).messageId);
});

test("persistent queries contain no recipient, subject, body, codes or link fields", async () => {
  const db = new FakeDatabase();
  const store = new PostgresEmailReceiptStore(db.pool());
  await store.deliver(fixture.data.id, messageFingerprint(parseEmailEvent(fixture)!), async () => {});
  assert.ok(db.queries.some(sql => sql.includes("FOR UPDATE NOWAIT")));
  assert.ok(db.queries.every(sql => !/to_email_address|subject|body_plain|otp_code/.test(sql)));
});

test("production wiring precedes parsers/auth/origin gates and preserves Clerk proxy", () => {
  const source = readFileSync(path.resolve("src/app.ts"), "utf8");
  assert.ok(source.indexOf("app.use(createClerkEmailRouter(") < source.indexOf("app.use(express.json("));
  assert.ok(source.indexOf("app.use(createClerkEmailRouter(") < source.indexOf("app.use(clerkMiddleware("));
  assert.ok(source.includes("app.use(CLERK_PROXY_PATH, clerkProxyMiddleware())"));
  assert.ok(source.includes("requireSameOrigin"));
});

test("diagnostics allow only fixed SMTP/PG categories, never exception contents", () => {
  const error = Object.assign(new Error("PRIVATE password code link body"), {
    code: "EAUTH", responseCode: 535, response: "PRIVATE SMTP transcript",
    command: "AUTH PRIVATE", recipient: "PRIVATE",
  });
  assert.deepEqual(deliveryDiagnostic(deliveryFailure("smtp_send", error)), {
    deliveryStage: "smtp_send", deliveryReason: "authentication_failed", smtpStatus: 535,
  });
  assert.deepEqual(deliveryDiagnostic(deliveryFailure("receipt_insert", { code: "42501" })), {
    deliveryStage: "receipt_insert", deliveryReason: "insufficient_privilege",
  });
  for (const code of ["PRIVATE", "__proto__", "constructor"]) {
    assert.deepEqual(deliveryDiagnostic(deliveryFailure("smtp_send", {
      code, responseCode: "PRIVATE", response: "PRIVATE",
    })), { deliveryStage: "smtp_send", deliveryReason: "unclassified" });
  }
  assert.deepEqual(deliveryDiagnostic(error), {
    deliveryStage: "unknown", deliveryReason: "unclassified",
  });
  assert.ok(!JSON.stringify(deliveryFailure("smtp_send", error)).includes("PRIVATE"));
});

test("SMTP configuration failure is categorized without disclosing invalid input", async () => {
  await assert.rejects(sendClerkEmail(parseEmailEvent(fixture)!, {
    SMTP_HOST: "PRIVATE invalid host", SMTP_PASS: "PRIVATE",
  }), error => {
    assert.deepEqual(deliveryDiagnostic(error), {
      deliveryStage: "smtp_config", deliveryReason: "invalid_configuration",
    });
    assert.ok(!String(error).includes("PRIVATE"));
    return true;
  });
});

test("webhook logs safe SMTP reason and preserves retry state and empty HTTP body", async () => {
  const db = new FakeDatabase(); const logs: unknown[] = [];
  await withEndpoint(db, async () => {
    throw Object.assign(new Error("PRIVATE email body and password"), {
      code: "EAUTH", responseCode: 535, response: "PRIVATE",
    });
  }, async post => {
    const response = await post();
    assert.equal(response.status, 503); assert.equal(await response.text(), "");
  }, () => secret, logs);
  assert.deepEqual(logs, [{
    code: "CLERK_EMAIL_DELIVERY_RETRY", deliveryStage: "smtp_send",
    deliveryReason: "authentication_failed", smtpStatus: 535,
  }]);
  assert.equal(db.row?.status, "pending"); assert.equal(db.row?.attempts, 1);
  assert.ok(!JSON.stringify(logs).includes("PRIVATE"));
  assert.ok(!JSON.stringify(logs).includes(fixture.data.to_email_address));
});

test("receipt SQL failures identify stage without logging SQL or data", async () => {
  for (const [sql, stage, code, reason] of [
    ["INSERT INTO", "receipt_insert", "42P01", "table_missing"],
    ["SELECT", "receipt_lock", "55P03", "lock_unavailable"],
    ["UPDATE", "receipt_sent", "42501", "insufficient_privilege"],
    ["COMMIT", "db_commit", "08006", "connection_failed"],
  ]) {
    const db = new FakeDatabase(); const logs: unknown[] = [];
    db.failAt = sql; db.errorCode = code;
    await withEndpoint(db, async () => {}, async post => {
      assert.equal((await post()).status, 503);
    }, () => secret, logs);
    assert.deepEqual(logs, [{
      code: "CLERK_EMAIL_DELIVERY_RETRY", deliveryStage: stage, deliveryReason: reason,
    }]);
    assert.equal(db.releases, 1);
    assert.ok(!JSON.stringify(logs).includes("PRIVATE"));
  }
});

test("database connect and failure-record errors are not misreported as SMTP errors", async () => {
  const pool = { connect: async () => {
    throw Object.assign(new Error("PRIVATE connection URL"), { code: "28P01" });
  } } as unknown as Pick<Pool, "connect">;
  await assert.rejects(new PostgresEmailReceiptStore(pool).deliver("ema_test", "hash", async () => {}), error => {
    assert.deepEqual(deliveryDiagnostic(error), {
      deliveryStage: "db_connect", deliveryReason: "authentication_failed",
    });
    return true;
  });
  const db = new FakeDatabase(); db.failAt = "UPDATE";
  const logs: unknown[] = [];
  await withEndpoint(db, async () => { throw new Error("PRIVATE SMTP"); }, async post => {
    assert.equal((await post()).status, 503);
  }, () => secret, logs);
  assert.deepEqual(logs, [{
    code: "CLERK_EMAIL_DELIVERY_RETRY", deliveryStage: "failure_record",
    deliveryReason: "insufficient_privilege",
  }]);
});
