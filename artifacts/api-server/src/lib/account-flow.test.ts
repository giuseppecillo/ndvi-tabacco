import test from "node:test";
import assert from "node:assert/strict";
import { clerkClient } from "@clerk/express";
import pool from "./db";
import { inviteAccount } from "./account-actions";
import { requireAccount, requireAdmin } from "../middlewares/access";

const account = {
  id: "synthetic-local-account", clerk_user_id: null, email: "synthetic@example.test",
  name: "Synthetic", role: "user" as const, status: "active" as const,
  privacy_version: null, created_at: new Date(), subscription_expires_at: null,
  subscription_duration_days: null,
};
function response() {
  return { locals: {} as Record<string, any>, code: 200, body: undefined as unknown,
    status(code: number) { this.code = code; return this; },
    json(body: unknown) { this.body = body; return this; }, setHeader() {} };
}
function request() {
  // Offline fixture only: Clerk Express brands its injected auth handler.
  return { auth: Object.assign(() => ({ tokenType: "session_token", userId: "user_synthetic", sessionId: "sess_synthetic" }),
      { [Symbol.for("@clerk/express.auth")]: true }),
    log: { error() {} } };
}
test("invitation notifies Clerk, retains the account ID and records the invitation ID", async t => {
  const calls: { sql: string; args: unknown[] }[] = [];
  t.mock.method(pool, "query", async (sql: string, args: unknown[]) => {
    calls.push({ sql, args });
    return { rowCount: 1, rows: [{ invitation_id: null }] };
  });
  const create = t.mock.method(clerkClient.invitations, "createInvitation", async (input: any) => {
    assert.equal(input.emailAddress, account.email);
    assert.equal(input.redirectUrl, "https://app.example.test/sign-up");
    assert.equal(input.notify, true); assert.equal(input.expiresInDays, 7);
    return { id: "inv_synthetic" } as any;
  });
  assert.equal(await inviteAccount(account, "https://app.example.test"), true);
  assert.equal(create.mock.callCount(), 1);
  assert.deepEqual(calls.at(-1)?.args, [account.id, "inv_synthetic"]);
  assert.ok(calls.every(c => !/INSERT INTO app_users|DELETE FROM/.test(c.sql)));
});
test("invitation cooldown never calls Clerk; failure allows later controlled retry", async t => {
  let available = false;
  const calls: string[] = [];
  t.mock.method(pool, "query", async (sql: string) => {
    calls.push(sql); return { rowCount: available ? 1 : 0, rows: [{ invitation_id: null }] };
  });
  const create = t.mock.method(clerkClient.invitations, "createInvitation", async () => { throw Error("synthetic"); });
  assert.equal(await inviteAccount(account, "https://app.example.test"), false);
  assert.equal(create.mock.callCount(), 0);
  available = true;
  await assert.rejects(inviteAccount(account, "https://app.example.test"));
  assert.equal(calls.at(-1), "UPDATE app_users SET invited_at=NULL WHERE id=$1");
});
test("first access binds a verified primary email to the existing local account", async t => {
  let bound = false, next = 0;
  t.mock.method(pool, "query", async (sql: string, args: unknown[]) => {
    if (sql.startsWith("UPDATE")) {
      assert.deepEqual(args, ["user_synthetic", account.email]);
      assert.match(sql, /clerk_user_id IS NULL AND status='active'/);
      bound = true;
      return { rowCount: 1, rows: [{ ...account, clerk_user_id: "user_synthetic" }] };
    }
    return { rowCount: 0, rows: [] };
  });
  t.mock.method(clerkClient.users, "getUser", async () => ({
    primaryEmailAddressId: "idn_synthetic",
    emailAddresses: [{ id: "idn_synthetic", emailAddress: "SYNTHETIC@example.test", verification: { status: "verified" } }],
  }) as any);
  const res = response();
  await requireAccount(request() as any, res as any, () => { next++; });
  assert.equal(bound, true); assert.equal(next, 1);
  assert.equal(res.locals.account.id, account.id);
  assert.equal(res.locals.account.clerk_user_id, "user_synthetic");
});
test("unverified or unapproved signups cannot create application accounts", async t => {
  let verified = false; const calls: string[] = [];
  t.mock.method(pool, "query", async (sql: string) => { calls.push(sql); return { rowCount: 0, rows: [] }; });
  t.mock.method(clerkClient.users, "getUser", async () => ({
    primaryEmailAddressId: "idn_synthetic",
    emailAddresses: [{ id: "idn_synthetic", emailAddress: account.email,
      verification: { status: verified ? "verified" : "unverified" } }],
  }) as any);
  for (const status of [false, true]) {
    verified = status; calls.length = 0;
    const res = response();
    await requireAccount(request() as any, res as any, () => assert.fail("Unauthorized signup"));
    assert.equal(res.code, 403);
    assert.ok(calls.every(sql => !sql.startsWith("INSERT")));
    if (!verified) assert.ok(calls.every(sql => !sql.startsWith("UPDATE")));
  }
});
test("linked accounts are reused; suspended users and non-admins are rejected", async t => {
  let suspended = false;
  t.mock.method(pool, "query", async () => ({ rowCount: 1,
    rows: [{ ...account, clerk_user_id: "user_synthetic", status: suspended ? "suspended" : "active" }] }));
  t.mock.method(clerkClient.users, "getUser", async () => { assert.fail("Already linked"); });
  const res = response(); let next = 0;
  await requireAccount(request() as any, res as any, () => { next++; });
  assert.equal(next, 1); assert.equal(res.locals.account.id, account.id);
  requireAdmin({} as any, res as any, () => assert.fail("User cannot be admin"));
  assert.equal(res.code, 403);
  suspended = true;
  const rejected = response();
  await requireAccount(request() as any, rejected as any, () => assert.fail("Suspended"));
  assert.equal(rejected.code, 403);
});
