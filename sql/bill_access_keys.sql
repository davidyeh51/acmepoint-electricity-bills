-- =============================================================================
-- ACMEPOINT Energy Services (6692) — Electricity Bills Portal 60-Day Access Keys
-- Applied via migration: bill_portal_access_keys_60d
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.bill_access_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL,
  key_hint text NOT NULL,
  key_salt text NOT NULL,
  key_hash text NOT NULL,
  scope text NOT NULL DEFAULT 'member' CHECK (scope = ANY (ARRAY['owner'::text, 'admin'::text, 'member'::text, 'viewer'::text])),
  can_export boolean NOT NULL DEFAULT true,
  can_edit boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  enforce_expiry boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '60 days'),
  usage_count integer NOT NULL DEFAULT 0,
  last_used_at timestamptz,
  created_by text NOT NULL DEFAULT 'system',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.bill_access_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bill_access_keys FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.bill_portal_config (
  key text PRIMARY KEY,
  value jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by text NOT NULL DEFAULT 'system',
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.bill_portal_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bill_portal_config FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.bill_audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_email text,
  action text NOT NULL,
  target text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bill_audit_logs_created_at_idx ON public.bill_audit_logs (created_at DESC);
ALTER TABLE public.bill_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bill_audit_logs FROM PUBLIC, anon, authenticated;
