-- Section-1 gaps tranche (2026-12-10).
-- 1. Memorial description: short family-written text on the public page.
--    Plain text, 1–600 characters; NULL = the fixed catalogue line is shown.
ALTER TABLE wallet ADD COLUMN description text
  CHECK (description IS NULL OR (char_length(description) BETWEEN 1 AND 600));

-- 2. AML/CFT monitoring alerts (proposal §15). Deterministic rules and name
--    screening open alerts; a person dismisses or escalates them (to the
--    MLRO, with the external reference). Facts hold numbers/ids only, no PII.
CREATE TABLE aml_alert (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule          text NOT NULL CHECK (rule IN ('PAYER_VELOCITY', 'STRUCTURING', 'LARGE_CONTRIBUTION', 'PAYEE_FAN_IN', 'SANCTIONS_POSSIBLE_MATCH')),
  severity      text NOT NULL CHECK (severity IN ('HIGH', 'MEDIUM', 'LOW')),
  dedupe_key    text NOT NULL UNIQUE CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  wallet_id     uuid REFERENCES wallet(id),
  subject_type  text NOT NULL CHECK (subject_type IN ('contribution', 'payee', 'payer')),
  subject_ref   text NOT NULL CHECK (length(subject_ref) BETWEEN 1 AND 128),
  facts         jsonb NOT NULL,
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DISMISSED', 'ESCALATED')),
  opened_at     timestamptz NOT NULL,
  decided_by    uuid REFERENCES person(id),
  decided_at    timestamptz,
  reason_code   text CHECK (reason_code IS NULL OR reason_code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  note          text CHECK (note IS NULL OR length(note) BETWEEN 10 AND 2000),
  external_ref  text CHECK (external_ref IS NULL OR length(external_ref) BETWEEN 3 AND 128),
  CHECK ((status = 'OPEN') = (decided_at IS NULL)),
  CHECK ((decided_at IS NULL) = (decided_by IS NULL)),
  CHECK (status = 'OPEN' OR (note IS NOT NULL AND reason_code IS NOT NULL)),
  CHECK (status <> 'ESCALATED' OR external_ref IS NOT NULL)
);
CREATE INDEX aml_alert_open ON aml_alert (opened_at) WHERE status = 'OPEN';
CREATE TRIGGER aml_alert_guard BEFORE UPDATE OR DELETE ON aml_alert
  FOR EACH ROW EXECUTE FUNCTION state_guard('status', 'OPEN>DISMISSED,OPEN>ESCALATED',
    '=decided_by', '=decided_at', '=reason_code', '=note', '=external_ref');

-- One screening result per subject (append-only): the scan never screens twice.
CREATE TABLE aml_screening (
  subject_type  text NOT NULL CHECK (subject_type IN ('contribution', 'payee')),
  subject_id    uuid NOT NULL,
  result        text NOT NULL CHECK (result IN ('CLEAR', 'POSSIBLE_MATCH')),
  provider      text NOT NULL CHECK (length(provider) BETWEEN 1 AND 64),
  screened_at   timestamptz NOT NULL,
  PRIMARY KEY (subject_type, subject_id)
);
CREATE TRIGGER aml_screening_append_only BEFORE UPDATE OR DELETE ON aml_screening
  FOR EACH ROW EXECUTE FUNCTION deny_mutation();

-- 3. Full contributor KYC (proposal §15 KYC tiers). A signed-in customer
--    submits an ID document + ID number (stored as a keyed hash only); a
--    staff reviewer who is not the person decides. Rows are never deleted.
CREATE TABLE kyc_check (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id      uuid NOT NULL REFERENCES person(id),
  id_document    uuid NOT NULL REFERENCES document(id),
  id_number_hash text NOT NULL CHECK (id_number_hash ~ '^[0-9a-f]{64}$'),
  full_name      text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 2 AND 120),
  status         text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  submitted_at   timestamptz NOT NULL,
  reviewer       uuid REFERENCES person(id),
  decided_at     timestamptz,
  reason_code    text CHECK (reason_code IS NULL OR reason_code IN ('ID_VERIFIED', 'ID_UNREADABLE', 'ID_MISMATCH', 'ID_EXPIRED', 'OTHER')),
  note           text CHECK (note IS NULL OR length(note) <= 2000),
  CHECK ((status = 'PENDING') = (decided_at IS NULL)),
  CHECK ((decided_at IS NULL) = (reviewer IS NULL)),
  CHECK ((decided_at IS NULL) = (reason_code IS NULL)),
  CHECK (status = 'PENDING' OR (status = 'APPROVED') = (reason_code = 'ID_VERIFIED')),
  CHECK (reviewer IS NULL OR reviewer <> person_id)
);
CREATE UNIQUE INDEX kyc_check_open ON kyc_check (person_id) WHERE status = 'PENDING';
CREATE INDEX kyc_check_person ON kyc_check (person_id, submitted_at);
CREATE TRIGGER kyc_check_guard BEFORE UPDATE OR DELETE ON kyc_check
  FOR EACH ROW EXECUTE FUNCTION state_guard('status', 'PENDING>APPROVED,PENDING>REJECTED',
    '=reviewer', '=decided_at', '=reason_code', '=note');

-- 4. Optional marketing opt-in at contribution time (proposal §17), only when
--    `marketing.enabled` is on. Recorded with the notice version shown; a
--    withdrawal is a set-once timestamp. Nothing here sends anything.
ALTER TABLE contribution
  ADD COLUMN marketing_opt_in_at   timestamptz,
  ADD COLUMN marketing_notice      text CHECK (marketing_notice IS NULL OR marketing_notice ~ '^[a-z0-9._-]{1,40}$'),
  ADD COLUMN marketing_withdrawn_at timestamptz,
  ADD CONSTRAINT contribution_marketing_shape CHECK (
    (marketing_opt_in_at IS NULL) = (marketing_notice IS NULL)
    AND (marketing_withdrawn_at IS NULL OR marketing_opt_in_at IS NOT NULL));
-- The withdrawal is the only marketing column that may change after insert.
DROP TRIGGER contribution_set_once ON contribution;
CREATE TRIGGER contribution_set_once BEFORE UPDATE OR DELETE ON contribution
  FOR EACH ROW EXECUTE FUNCTION allow_set_once('settled_state', 'settled_at', 'marketing_withdrawn_at');

-- 5. Staff single sign-on (OIDC, behind `staff.sso_enabled`, D14). One row per
--    started sign-in: only a hash of the state is kept (the PKCE verifier and
--    nonce are derived from the state with a server key, never stored), and
--    each state can be redeemed once, before it expires.
CREATE TABLE staff_sso_attempt (
  state_hash  text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  device_ref  text,
  created_at  timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  CHECK (expires_at > created_at)
);
CREATE TRIGGER staff_sso_attempt_set_once BEFORE UPDATE OR DELETE ON staff_sso_attempt
  FOR EACH ROW EXECUTE FUNCTION allow_set_once('used_at');
