import test from "node:test";
import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import {
  buildAdminNotificationMail,
  buildUserActivationMail,
  hashPasswordForClerk,
  preregistrationJson,
  type PreregistrationRow,
} from "./preregistration-store";

const sampleRow: PreregistrationRow = {
  id: "prereg-1",
  first_name: "Mario",
  last_name: "Rossi",
  email: "mario.rossi@azienda.it",
  username: "mario_rossi",
  password_hash: "pbkdf2_sha256$600000$AAAA$BBBB",
  plan: "pro",
  phone: "+39 333 1234567",
  address: "Via Roma 10",
  city: "Benevento",
  province: "BN",
  tax_code: "RSSMRA80A01A783Z",
  vat_number: "01234567890",
  status: "pending",
  activated_user_id: null,
  admin_notified_at: null,
  reviewed_at: null,
  created_at: new Date("2026-12-13T20:00:00.000Z"),
};

test("hashPasswordForClerk produces valid Clerk pbkdf2_sha256 digest verifiable with node:crypto", async () => {
  const digest = await hashPasswordForClerk("SuperSicura123!");
  const parts = digest.split("$");
  assert.equal(parts.length, 4);
  assert.equal(parts[0], "pbkdf2_sha256");
  assert.equal(parts[1], "600000");
  const salt = Buffer.from(parts[2], "base64");
  const expected = pbkdf2Sync("SuperSicura123!", salt, 600_000, 32, "sha256").toString("base64");
  assert.equal(parts[3], expected);
  assert.ok(!digest.includes("SuperSicura123!"));
});

test("preregistrationJson never exposes password_hash", () => {
  const json = preregistrationJson(sampleRow);
  assert.equal("passwordHash" in json, false);
  assert.equal("password_hash" in json, false);
  assert.equal(json.firstName, "Mario");
  assert.equal(json.lastName, "Rossi");
  assert.equal(json.username, "mario_rossi");
  assert.equal(json.plan, "pro");
  assert.equal(json.vatNumber, "01234567890");
});

test("buildAdminNotificationMail sends only 'richiesta iscrizioneNITROCROP' without personal data", () => {
  const mail = buildAdminNotificationMail();
  assert.equal(mail.subject, "richiesta iscrizioneNITROCROP");
  assert.equal(mail.text, "richiesta iscrizioneNITROCROP");
  assert.equal(mail.html, "<p>richiesta iscrizioneNITROCROP</p>");
});

test("buildUserActivationMail includes username, plan and direct login link", () => {
  const mail = buildUserActivationMail(
    sampleRow,
    "standard",
    "2026-12-14",
    "https://nitrocrop.taurusagsolution.com/sign-in",
  );
  assert.ok(mail.text.includes("mario_rossi"));
  assert.ok(mail.text.includes("mario.rossi@azienda.it"));
  assert.ok(mail.text.includes("https://nitrocrop.taurusagsolution.com/sign-in"));
  assert.ok(mail.text.includes("Standard — Fino a 50 rilievi e 50 mappe di prescrizione interpolate"));
  assert.ok(mail.html.includes("mario_rossi"));
  assert.ok(mail.html.includes("https://nitrocrop.taurusagsolution.com/sign-in"));
});
