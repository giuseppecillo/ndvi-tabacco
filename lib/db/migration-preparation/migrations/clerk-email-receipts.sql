-- PREPARED ONLY. Apply manually on the existing operational database after approval.
-- No application/startup/Publish code invokes this file.
-- Dedicated non-exposed schema; no changes to Clerk or existing application data.
BEGIN;
CREATE SCHEMA clerk_mail;
REVOKE ALL ON SCHEMA clerk_mail FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE clerk_mail.deliveries (
  email_id text PRIMARY KEY CHECK (email_id ~ '^ema_[A-Za-z0-9_-]+$'),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz,
  sent_at timestamptz,
  CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
-- Defend against managed default privileges, without modifying global defaults.
REVOKE ALL ON clerk_mail.deliveries FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE clerk_mail.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE clerk_mail.deliveries FORCE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA clerk_mail TO app_runtime;
GRANT SELECT ON clerk_mail.deliveries TO app_runtime;
GRANT INSERT (email_id,payload_hash) ON clerk_mail.deliveries TO app_runtime;
GRANT UPDATE (status,attempts,last_attempt_at,sent_at) ON clerk_mail.deliveries TO app_runtime;
CREATE POLICY clerk_mail_runtime_select ON clerk_mail.deliveries FOR SELECT TO app_runtime USING (true);
CREATE POLICY clerk_mail_runtime_insert ON clerk_mail.deliveries FOR INSERT TO app_runtime WITH CHECK (true);
CREATE POLICY clerk_mail_runtime_update ON clerk_mail.deliveries FOR UPDATE TO app_runtime USING (true) WITH CHECK (true);
-- Runtime has no DELETE, DDL or access delegation. Do not expose clerk_mail via Data API.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class c
    CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
    WHERE c.oid='clerk_mail.deliveries'::regclass
      AND (a.grantee NOT IN (c.relowner,'app_runtime'::regrole)
        OR (a.grantee='app_runtime'::regrole
          AND (a.is_grantable OR a.privilege_type NOT IN ('SELECT','INSERT','UPDATE'))))
  ) OR EXISTS (
    SELECT 1 FROM pg_namespace n
    CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a
    WHERE n.nspname='clerk_mail'
      AND (a.grantee NOT IN (n.nspowner,'app_runtime'::regrole)
        OR (a.grantee='app_runtime'::regrole
          AND (a.is_grantable OR a.privilege_type<>'USAGE')))
  ) THEN
    RAISE EXCEPTION 'Unexpected clerk_mail privileges; transaction must be rolled back';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE oid='clerk_mail.deliveries'::regclass
      AND relrowsecurity AND relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'clerk_mail RLS protection missing';
  END IF;
END $$;
COMMIT;
