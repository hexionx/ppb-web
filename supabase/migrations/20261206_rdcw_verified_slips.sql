-- Migration: RDCW Verified Payment Slips Ledger & Multi-Slip Partial Payment Accumulation
-- Date: 2026-12-06
-- Purpose: Adds cumulative multi-slip verification columns to `public.payments`,
--          expands status CHECK constraints for `PARTIAL_VERIFIED` / `PARTIAL_PAID`,
--          and creates `public.verified_payment_slips` with a UNIQUE index on `trans_ref`
--          to make slip replay impossible even under concurrent requests.

BEGIN;

-- 1. Extend `public.payments` with cumulative verified slip columns
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS verified_slips_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS paid_amount_thb NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overpaid_amount_thb NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rdcw_last_status TEXT,
  ADD COLUMN IF NOT EXISTS rdcw_last_reason TEXT;

-- 2. Expand status CHECK constraints cleanly to allow PARTIAL_VERIFIED / PARTIAL_PAID
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_status_check
  CHECK (status = ANY (ARRAY[
    'PENDING_TRANSFER'::text,
    'RECEIPT_UPLOADED'::text,
    'PARTIAL_VERIFIED'::text,
    'AWAITING_VERIFICATION'::text,
    'APPROVING'::text,
    'PAID'::text,
    'APPROVED'::text,
    'REJECTED'::text,
    'EXPIRED'::text,
    'CANCELLED'::text
  ]));

ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS invoices_status_check;
ALTER TABLE public.invoices
  ADD CONSTRAINT invoices_status_check
  CHECK (status = ANY (ARRAY[
    'UNPAID'::text,
    'RESERVED'::text,
    'PARTIAL_PAID'::text,
    'AWAITING_VERIFICATION'::text,
    'APPROVING'::text,
    'PAID'::text,
    'REJECTED'::text,
    'CANCELLED'::text
  ]));

-- 3. Dedicated verified_payment_slips ledger with UNIQUE(trans_ref) anti-duplicate constraint
CREATE TABLE IF NOT EXISTS public.verified_payment_slips (
  slip_id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES public.payments(payment_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  trans_ref TEXT NOT NULL,
  file_id TEXT,
  file_sha256 TEXT,
  amount_thb NUMERIC(12, 2) NOT NULL CHECK (amount_thb > 0),
  sender_name TEXT,
  receiver_name TEXT,
  sending_bank TEXT,
  receiving_bank TEXT,
  trans_date TEXT,
  trans_time TEXT,
  raw_provider TEXT NOT NULL DEFAULT 'RDCW',
  verified_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_verified_payment_slips_trans_ref_uniq
  ON public.verified_payment_slips (trans_ref);

CREATE INDEX IF NOT EXISTS idx_verified_payment_slips_payment_id
  ON public.verified_payment_slips (payment_id);

CREATE INDEX IF NOT EXISTS idx_verified_payment_slips_file_sha256
  ON public.verified_payment_slips (file_sha256)
  WHERE file_sha256 IS NOT NULL AND file_sha256 <> '';

-- 4. RLS: writes strictly restricted to service_role (Edge Functions); reads allowed for portal backend
ALTER TABLE public.verified_payment_slips ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pb_verified_slips_service_all ON public.verified_payment_slips;
CREATE POLICY pb_verified_slips_service_all
  ON public.verified_payment_slips FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS pb_verified_slips_read_anon ON public.verified_payment_slips;
CREATE POLICY pb_verified_slips_read_anon
  ON public.verified_payment_slips FOR SELECT
  TO anon, authenticated
  USING (true);

-- 5. Enable Full-Automated RDCW verification & auto-approve by default (Admin toggleable)
INSERT INTO public.settings (setting_key, setting_value, updated_at_utc)
VALUES
  ('RDCW_AUTO_VERIFY_ENABLED', 'true', NOW()),
  ('RDCW_AUTO_APPROVE_MATCHED', 'true', NOW())
ON CONFLICT (setting_key) DO UPDATE SET
  setting_value = EXCLUDED.setting_value,
  updated_at_utc = NOW();

COMMIT;
