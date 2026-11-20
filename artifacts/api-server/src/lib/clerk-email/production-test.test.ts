import { test } from "node:test";
import assert from "node:assert/strict";
import type { Pool, PoolClient } from "pg";
import { runProductionSmtpTest, SMTP_TEST_CAMPAIGN, SMTP_TEST_RECEIPT, SMTP_INVITATION_CAMPAIGN, SMTP_INVITATION_RECEIPT,
  SMTP_ACCOUNT_NOTICES_CAMPAIGN, SMTP_PASSWORD_NOTICE_RECEIPT } from "./production-test";
import { verifyAndSendSmtpTest } from "./smtp";
import { deliveryDiagnostic, deliveryFailure } from "./diagnostics";
import { smtpTestConfigurationIssues, smtpTestConfigurationReport } from "./message";

// Synthetic only. No process.env, real SMTP connection, logger or DB imports.
const env: NodeJS.ProcessEnv = {
  NODE_ENV: "production", NITROCROP_DB_BACKEND: "supabase",
  NITROCROP_SMTP_TEST_ONCE: SMTP_TEST_CAMPAIGN,
  NITROCROP_SMTP_TEST_TO: "recipient@example.test",
  SMTP_HOST: "smtp.example.test", SMTP_PORT: "465",
  SMTP_USER: "private-synthetic-user", SMTP_PASS: "private-synthetic-password",
  MAIL_FROM: "sender@example.test",
};
const message = {
  id: "ema_synthetic_direct", object: "email" as const, delivered_by_clerk: false as const,
  to_email_address: "recipient@example.test", subject: "Synthetic test",
  body_plain: "Synthetic test body",
};

function harness(options: { failClaimCommit?: boolean; failUpdate?: boolean; receipt?: string } = {}) {
  const events: Record<string, unknown>[] = [];
  const queries: string[] = [];
  let claimed = false;
  let connections = 0;
  let releases = 0;
  const pool = { connect: async () => {
    connections++;
    let inserted = false;
    return {
      query: async (sql: string, args?: unknown[]) => {
        queries.push(sql);
        if (sql.includes("INSERT INTO")) {
          assert.equal(args?.length, 2);
          assert.equal(args![0], options.receipt ?? "ema_direct_smtp_aruba_v5");
          assert.match(String(args![1]), /^[a-f0-9]{64}$/);
          inserted = !claimed;
          // Model a concurrent winner/uncertain commit conservatively: no retry.
          claimed = true;
          return { rows: inserted ? [{ email_id: args![0] }] : [] };
        }
        if (sql === "COMMIT" && inserted && options.failClaimCommit) {
          throw Object.assign(new Error("PRIVATE DB detail"), { code: "08006" });
        }
        if (sql.startsWith("UPDATE") && options.failUpdate) {
          throw Object.assign(new Error("PRIVATE DB detail"), { code: "42501" });
        }
        return { rows: [] };
      },
      release: () => { releases++; },
    } as unknown as PoolClient;
  } } as Pick<Pool, "connect">;
  const log = {
    info: (fields: object) => { events.push(fields as Record<string, unknown>); },
    error: (fields: object) => { events.push(fields as Record<string, unknown>); },
  };
  return { pool, log, queries, events,
    get connections() { return connections; }, get releases() { return releases; } };
}

test("owner-authorized fifth attempt uses a distinct fixed receipt without resetting earlier attempts", () => {
  assert.equal(SMTP_TEST_CAMPAIGN, "aruba-direct-v1");
  assert.equal(SMTP_TEST_RECEIPT, "ema_direct_smtp_aruba_v5");
  assert.notEqual(SMTP_TEST_RECEIPT, "ema_direct_smtp_aruba_v1");
  assert.notEqual(SMTP_TEST_RECEIPT, "ema_direct_smtp_aruba_v2");
  assert.notEqual(SMTP_TEST_RECEIPT, "ema_direct_smtp_aruba_v3");
  assert.notEqual(SMTP_TEST_RECEIPT, "ema_direct_smtp_aruba_v4");
});

test("owner-authorized second invitation attempt preserves a distinct durable receipt and local Message-ID", async () => {
  assert.equal(SMTP_INVITATION_CAMPAIGN, "aruba-invito-v1");
  assert.equal(SMTP_INVITATION_RECEIPT, "ema_direct_smtp_invito_v2");
  assert.notEqual(SMTP_INVITATION_RECEIPT, "ema_direct_smtp_invito_v1");
  const result = await verifyAndSendSmtpTest({ ...message, id: SMTP_INVITATION_RECEIPT },
    env, () => {}, () => ({
      verify: async () => true,
      sendMail: async mail => {
        assert.equal(mail.messageId, "<nitrocrop-smtp-invito-v2@nitrocrop.taurusagsolution.com>");
        return { accepted: ["synthetic"], rejected: [] };
      },
      close: () => {},
    }));
  assert.equal(result.acceptedCount, 1);
});

test("invitation mailbox test prioritizes dedicated recipient, sends once and never falls back on credentials", async () => {
  const h = harness({ receipt: SMTP_INVITATION_RECEIPT }); let sends = 0;
  const settings = { ...env, NITROCROP_SMTP_TEST_ONCE: SMTP_INVITATION_CAMPAIGN,
    NITROCROP_SMTP_INVITO_TEST_TO: "invitation-recipient@example.test",
    SMTP_USER_INVITO: "invitation-user@example.test", SMTP_PASS_INVITO: "synthetic-invitation-password",
    MAIL_FROM_INVITO: "invitation-sender@example.test" };
  const send = async (mail: typeof message, config: NodeJS.ProcessEnv, verified: () => void) => {
    sends++; verified();
    assert.equal(mail.to_email_address, settings.NITROCROP_SMTP_INVITO_TEST_TO);
    assert.equal(config.SMTP_USER, settings.SMTP_USER_INVITO);
    assert.equal(config.MAIL_FROM, settings.MAIL_FROM_INVITO);
    assert.equal(mail.id, SMTP_INVITATION_RECEIPT);
    return { acceptedCount: 1, rejectedCount: 0, messageId: "synthetic" };
  };
  await runProductionSmtpTest({ env: settings, pool: h.pool, log: h.log, send });
  assert.equal(sends, 0);
  for (let i = 0; i < 2; i++) await runProductionSmtpTest({ env: settings, pool: h.pool, log: h.log, send, mode: "invitation" });
  assert.equal(sends, 1);
  for (const field of ["SMTP_PASS_INVITO", "MAIL_FROM_INVITO"]) {
    const blocked = harness({ receipt: SMTP_INVITATION_RECEIPT });
    await runProductionSmtpTest({ env: { ...settings, [field]: undefined }, pool: blocked.pool,
      log: blocked.log, mode: "invitation", send: async () => assert.fail("Missing dedicated configuration") });
    assert.equal(blocked.connections, 0);
  }
});

test("direct SMTP test is inert by default and blocked outside Production Supabase", async () => {
  for (const settings of [
    { ...env, NITROCROP_SMTP_TEST_ONCE: undefined },
    { ...env, NITROCROP_SMTP_TEST_ONCE: "1" },
    { ...env, NODE_ENV: "development" },
    { ...env, NITROCROP_DB_BACKEND: "replit" },
  ]) {
    const h = harness();
    await runProductionSmtpTest({ ...h, env: settings, send: async () => {
      assert.fail("SMTP must not run");
    } });
    assert.equal(h.connections, 0);
  }
});

test("padded invitation activation sends once without modifying SMTP credentials", async () => {
  const settings = { ...env, NITROCROP_SMTP_TEST_ONCE: `  ${SMTP_INVITATION_CAMPAIGN}  `,
    SMTP_USER_INVITO: "invite-user", SMTP_PASS_INVITO: " opaque password ",
    MAIL_FROM_INVITO: "invite@example.test" };
  const h = harness({ receipt: SMTP_INVITATION_RECEIPT });
  let sends = 0;
  const send: typeof verifyAndSendSmtpTest = async (_mail, config, verified) => {
    sends++;
    assert.equal(config.SMTP_PASS, " opaque password ");
    verified();
    return { acceptedCount: 1, rejectedCount: 0, messageId: "synthetic" };
  };
  await runProductionSmtpTest({ ...h, env: settings, send });
  await runProductionSmtpTest({ ...h, env: settings, mode: "password-change", send });
  assert.equal(h.connections, 0);
  await runProductionSmtpTest({ ...h, env: settings, mode: "invitation", send });
  await runProductionSmtpTest({ ...h, env: settings, mode: "invitation", send });
  assert.equal(sends, 1);
  assert.equal(settings.NITROCROP_SMTP_TEST_ONCE, `  ${SMTP_INVITATION_CAMPAIGN}  `);
});

test("blank or internally altered activation remains inert", async () => {
  for (const activation of ["   ", "aruba- invito-v1", "aruba-invito-v1-extra"]) {
    const h = harness();
    for (const mode of [undefined, "invitation", "password-change"] as const) {
      await runProductionSmtpTest({ ...h, env: { ...env, NITROCROP_SMTP_TEST_ONCE: activation }, mode,
        send: async () => assert.fail("Unknown campaign must remain inert") });
    }
    assert.equal(h.connections, 0);
  }
});

test("paired invitation and password notice send at most once per channel, to one dedicated recipient", async () => {
  const settings = { ...env, NITROCROP_SMTP_TEST_ONCE: SMTP_ACCOUNT_NOTICES_CAMPAIGN,
    NITROCROP_SMTP_ACCOUNT_TEST_TO: "account-test@example.test",
    SMTP_USER_INVITO: "invite-user", SMTP_PASS_INVITO: "invite-password",
    MAIL_FROM_INVITO: "invite@example.test" };
  const plain = harness();
  await runProductionSmtpTest({ ...plain, env: settings, send: async () => assert.fail("No third email") });
  assert.equal(plain.connections, 0);
  for (const mode of ["invitation", "password-change"] as const) {
    const h = harness({ receipt: mode === "invitation" ? SMTP_INVITATION_RECEIPT : SMTP_PASSWORD_NOTICE_RECEIPT });
    let sends = 0;
    const send = async (mail: typeof message, config: NodeJS.ProcessEnv, verified: () => void) => {
      sends++; verified();
      assert.equal(mail.to_email_address, settings.NITROCROP_SMTP_ACCOUNT_TEST_TO);
      assert.equal(config.SMTP_USER, mode === "invitation" ? settings.SMTP_USER_INVITO : env.SMTP_USER);
      assert.equal(config.SMTP_PASS, mode === "invitation" ? settings.SMTP_PASS_INVITO : env.SMTP_PASS);
      assert.equal(config.MAIL_FROM, mode === "invitation" ? settings.MAIL_FROM_INVITO : env.MAIL_FROM);
      assert.match(mail.subject, /TEST/);
      assert.doesNotMatch(mail.body_plain, /https?:\/\//);
      if (mode === "password-change") assert.match(mail.body_plain, /password NON è stata cambiata/);
      else assert.match(mail.body_plain, /Non è un invito reale/);
      return { acceptedCount: 1, rejectedCount: 0, messageId: "synthetic" };
    };
    await runProductionSmtpTest({ ...h, env: settings, mode, send });
    await runProductionSmtpTest({ ...h, env: settings, mode, send });
    assert.equal(sends, 1);
    assert.ok(h.events.every(event => event.channel === (mode === "invitation" ? "invitation" : "password_change")));
  }
});

test("paired tests never send without any recipient or the intended channel credentials", async () => {
  const settings = { ...env, NITROCROP_SMTP_TEST_ONCE: SMTP_ACCOUNT_NOTICES_CAMPAIGN,
    NITROCROP_SMTP_TEST_TO: undefined };
  for (const mode of ["invitation", "password-change"] as const) {
    const h = harness();
    await runProductionSmtpTest({ ...h, env: settings, mode,
      send: async () => assert.fail("Dedicated recipient and credentials required") });
    assert.equal(h.connections, 0);
  }
  const h = harness();
  await runProductionSmtpTest({ ...h, env, mode: "password-change",
    send: async () => assert.fail("Legacy flag cannot activate password notice") });
  assert.equal(h.connections, 0);
});

test("shared TEST_TO survives channel selection without logging its value", async () => {
  for (const campaign of [SMTP_INVITATION_CAMPAIGN, SMTP_ACCOUNT_NOTICES_CAMPAIGN]) {
    const modes = campaign === SMTP_INVITATION_CAMPAIGN
      ? ["invitation"] as const : ["invitation", "password-change"] as const;
    for (const mode of modes) {
      const h = harness({ receipt: mode === "invitation" ? SMTP_INVITATION_RECEIPT : SMTP_PASSWORD_NOTICE_RECEIPT });
      const settings = { ...env, NITROCROP_SMTP_TEST_ONCE: campaign,
        SMTP_USER_INVITO: "invite-user", SMTP_PASS_INVITO: "invite-password",
        MAIL_FROM_INVITO: "invite@example.test" };
      let sends = 0;
      await runProductionSmtpTest({ ...h, env: settings, mode, send: async (mail, config, verified) => {
        sends++; verified();
        assert.equal(mail.to_email_address, env.NITROCROP_SMTP_TEST_TO);
        assert.equal(config.SMTP_USER, mode === "invitation" ? settings.SMTP_USER_INVITO : env.SMTP_USER);
        return { acceptedCount: 1, rejectedCount: 0, messageId: "synthetic" };
      } });
      assert.equal(sends, 1);
      assert.ok(h.events.every(event => event.recipientSetting === "NITROCROP_SMTP_TEST_TO"));
      assert.ok(h.events.every(event => event.campaign === campaign));
      assert.ok(!JSON.stringify(h.events).includes(String(env.NITROCROP_SMTP_TEST_TO)));
    }
  }
});

test("invalid explicit recipient never falls back to a valid shared address", async () => {
  for (const campaign of [SMTP_INVITATION_CAMPAIGN, SMTP_ACCOUNT_NOTICES_CAMPAIGN]) {
    const h = harness();
    await runProductionSmtpTest({ ...h, mode: "invitation",
      env: { ...env, NITROCROP_SMTP_TEST_ONCE: campaign,
        NITROCROP_SMTP_INVITO_TEST_TO: "", NITROCROP_SMTP_ACCOUNT_TEST_TO: "not-an-email",
        SMTP_USER_INVITO: "invite-user", SMTP_PASS_INVITO: "invite-password", MAIL_FROM_INVITO: "invite@example.test" },
      send: async () => assert.fail("Explicit invalid settings must block") });
    assert.equal(h.connections, 0);
  }
});

test("invalid SMTP configuration or recipient stops before DB or network", async () => {
  for (const settings of [
    { ...env, SMTP_PORT: "587" }, { ...env, SMTP_PASS: undefined },
    { ...env, NITROCROP_SMTP_TEST_TO: "not-an-email" },
    { ...env, NITROCROP_SMTP_TEST_TO: "x@example.test\r\nBcc: y@example.test" },
  ]) {
    const h = harness();
    await runProductionSmtpTest({ ...h, env: settings });
    assert.equal(h.connections, 0);
    assert.deepEqual(h.events, [{
      code: "SMTP_DIRECT_TEST_FAILED", deliveryStage: "smtp_config",
      deliveryReason: "invalid_configuration",
      configurationIssues: smtpTestConfigurationIssues(settings),
      configurationChecks: smtpTestConfigurationReport(settings),
    }]);
  }
});

test("configuration diagnostics identify each field without exposing values or Zod errors", async () => {
  const invalidValues = {
    SMTP_HOST: "https://PRIVATE-host.example.test:465",
    SMTP_PORT: "PRIVATE-port",
    SMTP_USER: "",
    SMTP_PASS: undefined,
    MAIL_FROM: "PRIVATE Sender <sender@example.test>",
    NITROCROP_SMTP_TEST_TO: "PRIVATE-recipient",
  };
  const expected = [
    { field: "SMTP_HOST", reason: "invalid_format", detail: "hostname_only_no_protocol" },
    { field: "SMTP_PORT", reason: "invalid_value", detail: "port_must_be_465" },
    { field: "SMTP_USER", reason: "empty", detail: "nonempty_required" },
    { field: "SMTP_PASS", reason: "missing", detail: "required_field" },
    { field: "MAIL_FROM", reason: "invalid_format", detail: "email_only_no_display_name" },
    { field: "NITROCROP_SMTP_TEST_TO", reason: "invalid_format", detail: "email_format" },
  ];
  for (const issue of expected) {
    const field = issue.field as keyof typeof invalidValues;
    const h = harness();
    await runProductionSmtpTest({
      ...h, env: { ...env, [field]: invalidValues[field] },
      send: async () => assert.fail("Invalid config must never send"),
    });
    assert.deepEqual(h.events[0]?.configurationIssues, [issue]);
    assert.equal(h.connections, 0);
    assert.ok(!JSON.stringify(h.events).includes("PRIVATE"));
    for (const privateValue of [env.SMTP_PASS, env.SMTP_USER, env.MAIL_FROM,
      env.SMTP_HOST, env.NITROCROP_SMTP_TEST_TO]) {
      assert.ok(!JSON.stringify(h.events).includes(privateValue!));
    }
  }
  assert.deepEqual(smtpTestConfigurationIssues({ ...env, ...invalidValues }), expected);
  assert.deepEqual(smtpTestConfigurationIssues(env), []);
});

test("missing and empty fields are distinct and multiple failures are reported together", () => {
  for (const field of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS",
    "MAIL_FROM", "NITROCROP_SMTP_TEST_TO"]) {
    assert.deepEqual(smtpTestConfigurationIssues({ ...env, [field]: undefined }),
      [{ field, reason: "missing", detail: "required_field" }]);
    assert.deepEqual(smtpTestConfigurationIssues({ ...env, [field]: "" }),
      [{ field, reason: "empty", detail: "nonempty_required" }]);
  }
  const issues = smtpTestConfigurationIssues({
    ...env, SMTP_PORT: " 465 ", MAIL_FROM: "sender@example.test\n",
  });
  assert.deepEqual(issues.map(issue => issue.field), ["SMTP_PORT", "MAIL_FROM"]);
});

test("diagnostic-only mode never claims or sends, even with valid configuration", async () => {
  const h = harness();
  await runProductionSmtpTest({
    ...h, env: { ...env, NITROCROP_SMTP_TEST_DIAGNOSTIC_ONLY: "1" },
    send: async () => assert.fail("Diagnostic-only mode must never send"),
  });
  assert.deepEqual(h.events, [{ code: "SMTP_DIRECT_TEST_CONFIG_VALID", diagnosticOnly: true,
    configurationChecks: smtpTestConfigurationReport(env) }]);
  assert.equal(h.connections, 0);
  assert.deepEqual(h.queries, []);
});

test("detailed diagnostics classify formatting without exposing or correcting inputs", () => {
  const cases = [
    ["SMTP_HOST", "smtps://private.example.test", "hostname_only_no_protocol"],
    ["SMTP_HOST", "private.example.test:465", "hostname_only_no_port"],
    ["SMTP_HOST", "private.example.test/path", "hostname_only_no_path"],
    ["SMTP_HOST", "private_host", "hostname_characters"],
    ["SMTP_HOST", " private.example.test ", "surrounding_whitespace"],
    ["SMTP_PORT", "\"465\"", "quotes_not_allowed"],
    ["SMTP_PORT", " 465 ", "surrounding_whitespace"],
    ["SMTP_PORT", "587", "port_must_be_465"],
    ["MAIL_FROM", "Private Name <private@example.test>", "email_only_no_display_name"],
    ["NITROCROP_SMTP_TEST_TO", "a@example.test,b@example.test", "single_email_required"],
    ["MAIL_FROM", "private@example.test\r\n", "line_break_not_allowed"],
    ["MAIL_FROM", "'private@example.test'", "quotes_not_allowed"],
  ];
  for (const [field, value, detail] of cases) {
    const settings = { ...env, [field!]: value };
    const report = smtpTestConfigurationReport(settings);
    assert.equal(report.find(check => check.field === field)?.status, "invalid");
    assert.equal(smtpTestConfigurationIssues(settings)[0]?.detail, detail);
    assert.ok(!JSON.stringify(report).includes(value!));
    assert.equal(settings[field!], value, "Never normalize configuration silently");
  }
});

test("configuration report never claims credentials are authenticated or inspects password format", () => {
  const report = smtpTestConfigurationReport({
    ...env, SMTP_PASS: " 'PRIVATE password with spaces'\n",
    UNRELATED_SECRET: "PRIVATE unrelated secret",
  });
  assert.equal(report.length, 6);
  for (const field of ["SMTP_USER", "SMTP_PASS"]) {
    assert.deepEqual(report.find(check => check.field === field),
      { field, status: "present_not_authenticated" });
  }
  assert.ok(!JSON.stringify(report).includes("PRIVATE"));
  assert.ok(report.filter(check => !["SMTP_USER", "SMTP_PASS"].includes(check.field))
    .every(check => check.status === "format_valid"));
});

test("verify precedes exactly one send; TLS465 and original message are preserved", async () => {
  const order: string[] = [];
  const result = await verifyAndSendSmtpTest(message, env, () => {
    order.push("verified");
  }, options => {
    assert.equal(options.port, 465);
    assert.equal(options.secure, true);
    assert.equal(options.tls.rejectUnauthorized, true);
    assert.equal(options.tls.servername, env.SMTP_HOST);
    assert.equal(options.tls.minVersion, "TLSv1.2");
    assert.equal(options.logger, false);
    assert.equal(options.debug, false);
    return {
      verify: async () => { order.push("verify"); return true; },
      sendMail: async mail => {
        order.push("send");
        assert.equal(mail.from.address, env.MAIL_FROM);
        assert.equal(mail.to.address, message.to_email_address);
        assert.equal(mail.subject, message.subject);
        assert.equal(mail.text, message.body_plain);
        return { accepted: ["PRIVATE recipient"], rejected: [], messageId: "PRIVATE server ID" };
      },
      close: () => { order.push("close"); },
    };
  });
  assert.deepEqual(order, ["verify", "verified", "send", "close"]);
  assert.deepEqual(result, {
    acceptedCount: 1, rejectedCount: 0,
    messageId: "<nitrocrop-smtp-aruba-v5@nitrocrop.taurusagsolution.com>",
  });
});

test("TLS/auth failure closes transport, does not send and strips private details", async () => {
  for (const [code, reason] of [
    ["EAUTH", "authentication_failed"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "tls_hostname_failed"],
    ["CERT_HAS_EXPIRED", "tls_certificate_failed"],
  ]) {
    let closed = false;
    await assert.rejects(verifyAndSendSmtpTest(message, env, () => assert.fail(), () => ({
      verify: async () => {
        throw Object.assign(new Error("PRIVATE password and server response"), {
          code, responseCode: 535, response: "PRIVATE", command: "PRIVATE",
        });
      },
      sendMail: async () => { assert.fail("No send after failed verify"); },
      close: () => { closed = true; },
    })), error => {
      assert.deepEqual(deliveryDiagnostic(error), {
        deliveryStage: "smtp_verify", deliveryReason: reason, smtpStatus: 535,
      });
      assert.ok(!JSON.stringify(error).includes("PRIVATE"));
      return true;
    });
    assert.equal(closed, true);
  }
});

test("SMTP rejection is reported without an automatic second send", async () => {
  let sends = 0;
  await assert.rejects(verifyAndSendSmtpTest(message, env, () => {}, () => ({
    verify: async () => true,
    sendMail: async () => {
      sends++;
      throw Object.assign(new Error("PRIVATE envelope"), { code: "EENVELOPE", responseCode: 550 });
    },
    close: () => {},
  })), error => {
    assert.deepEqual(deliveryDiagnostic(error), {
      deliveryStage: "smtp_send", deliveryReason: "envelope_rejected", smtpStatus: 550,
    });
    return true;
  });
  assert.equal(sends, 1);
});

test("unconfirmed verification or rejected result is not reported as success", async () => {
  await assert.rejects(verifyAndSendSmtpTest(message, env, () => assert.fail(), () => ({
    verify: async () => false,
    sendMail: async () => assert.fail("Unconfirmed TLS/auth must prevent send"),
    close: () => {},
  })), error => {
    assert.deepEqual(deliveryDiagnostic(error), {
      deliveryStage: "smtp_verify", deliveryReason: "verification_not_confirmed",
    });
    return true;
  });
  await assert.rejects(verifyAndSendSmtpTest(message, env, () => {}, () => ({
    verify: async () => true,
    sendMail: async () => ({ accepted: [], rejected: ["PRIVATE recipient"] }),
    close: () => {},
  })), error => {
    assert.deepEqual(deliveryDiagnostic(error), {
      deliveryStage: "smtp_send", deliveryReason: "not_accepted",
      acceptedCount: 0, rejectedCount: 1,
    });
    return true;
  });
});

test("durable claim precedes network; restarts and concurrent instances do not resend", async () => {
  const h = harness();
  let sends = 0;
  const send: typeof verifyAndSendSmtpTest = async (mail, settings, verified) => {
    assert.ok(h.queries.includes("COMMIT"));
    assert.equal(h.releases, 1);
    assert.equal(settings, env);
    assert.equal(mail.subject, "Test SMTP Aruba da Nitrocrop");
    assert.equal(mail.body_plain,
      "Questa email verifica l’invio diretto dal backend Replit tramite Aruba, senza coinvolgere Clerk.");
    sends++;
    verified();
    return { acceptedCount: 1, rejectedCount: 0, messageId: "synthetic-local-id" };
  };
  await Promise.all([
    runProductionSmtpTest({ ...h, env, send }),
    runProductionSmtpTest({ ...h, env, send }),
  ]);
  await runProductionSmtpTest({ ...h, env, send });
  assert.equal(sends, 1);
  assert.equal(h.connections, h.releases);
  assert.ok(h.events.some(e => e.code === "SMTP_DIRECT_TEST_RECORDED"));
  const accepted = h.events.find(e => e.code === "SMTP_DIRECT_TEST_ACCEPTED");
  assert.equal(accepted?.inboxDelivery, "unconfirmed");
  const logs = JSON.stringify(h.events);
  for (const value of [env.SMTP_USER, env.SMTP_PASS, env.MAIL_FROM, env.NITROCROP_SMTP_TEST_TO,
    "Questa email", "Test SMTP Aruba da Nitrocrop"]) {
    assert.ok(!logs.includes(value!));
  }
  assert.ok(h.queries.every(sql => !/\b(CREATE|ALTER|DROP|DELETE|TRUNCATE)\b/.test(sql)));
  assert.ok(h.queries.filter(sql => /INSERT|UPDATE/.test(sql))
    .every(sql => sql.includes("clerk_mail.deliveries")));
});

test("uncertain claim COMMIT stops before SMTP and does not retry on restart", async () => {
  const h = harness({ failClaimCommit: true });
  const send: typeof verifyAndSendSmtpTest = async () => { assert.fail("No SMTP"); };
  await runProductionSmtpTest({ ...h, env, send });
  await runProductionSmtpTest({ ...h, env, send });
  assert.ok(h.events.some(e => e.deliveryStage === "db_commit"));
  assert.ok(h.queries.includes("ROLLBACK"));
  assert.equal(h.connections, h.releases);
});

test("failed SMTP verification consumes the attempt and never retries automatically", async () => {
  const h = harness();
  let calls = 0;
  const send: typeof verifyAndSendSmtpTest = async () => {
    calls++;
    throw deliveryFailure("smtp_verify", { code: "EAUTH", responseCode: 535 });
  };
  await runProductionSmtpTest({ ...h, env, send });
  await runProductionSmtpTest({ ...h, env, send });
  assert.equal(calls, 1);
  assert.ok(!h.queries.some(q => q.startsWith("UPDATE")));
  assert.ok(h.events.some(e => e.deliveryStage === "smtp_verify" && e.smtpStatus === 535));
});

test("SMTP accepted then DB failure does not resend and keeps acceptance evidence", async () => {
  const h = harness({ failUpdate: true });
  let sends = 0;
  const send: typeof verifyAndSendSmtpTest = async (_mail, _env, verified) => {
    sends++; verified();
    return { acceptedCount: 1, rejectedCount: 0, messageId: "synthetic-local-id" };
  };
  await runProductionSmtpTest({ ...h, env, send });
  await runProductionSmtpTest({ ...h, env, send });
  assert.equal(sends, 1);
  assert.ok(h.events.some(e => e.code === "SMTP_DIRECT_TEST_ACCEPTED"));
  assert.ok(h.events.some(e => e.deliveryStage === "receipt_sent"));
  assert.equal(h.connections, h.releases);
});

test("database connection failure is sanitized and prevents network activity", async () => {
  const h = harness();
  const pool = { connect: async () => {
    throw Object.assign(new Error("PRIVATE connection string"), { code: "28P01" });
  } } as unknown as Pick<Pool, "connect">;
  await runProductionSmtpTest({ ...h, pool, env, send: async () => assert.fail() });
  assert.deepEqual(h.events, [{
    code: "SMTP_DIRECT_TEST_FAILED", deliveryStage: "db_connect",
    deliveryReason: "authentication_failed",
  }]);
});
