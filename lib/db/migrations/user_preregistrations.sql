-- Idempotent schema migration for user pre-registrations.
-- Apply to Supabase Production only after explicit owner authorization.

CREATE TABLE IF NOT EXISTS public.user_preregistrations (
  id text PRIMARY KEY,
  first_name text NOT NULL,
  last_name text NOT NULL,
  email text NOT NULL,
  username text NOT NULL,
  password_hash text,
  plan text NOT NULL CHECK (plan IN ('standard', 'pro')),
  phone text NOT NULL,
  address text NOT NULL,
  city text NOT NULL,
  province text NOT NULL,
  tax_code text NOT NULL,
  vat_number text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'activated', 'rejected')),
  activated_user_id text REFERENCES public.app_users(id) ON DELETE SET NULL,
  admin_notified_at timestamp with time zone,
  reviewed_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS user_preregistrations_pending_email_idx
  ON public.user_preregistrations (lower(email))
  WHERE status = 'pending';

CREATE UNIQUE INDEX IF NOT EXISTS user_preregistrations_pending_username_idx
  ON public.user_preregistrations (lower(username))
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS user_preregistrations_status_created_idx
  ON public.user_preregistrations (status, created_at DESC);
