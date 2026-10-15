BEGIN;
-- A durable one-shot dispatch journal. An ambiguous PATCH is never replayed.
CREATE TABLE IF NOT EXISTS console.argocd_operation (
  id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  idempotency_key uuid NOT NULL,
  application text NOT NULL CHECK (application IN ('rcc-cc1-web','rcc-cc1-pilot')),
  application_uid uuid NOT NULL,
  generation bigint NOT NULL CHECK (generation > 0),
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{40}$'),
  payload_digest text NOT NULL CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 8 AND 500),
  state text NOT NULL CHECK (state IN ('dispatching','accepted','unknown','Running','Terminating','Succeeded','Failed','Error')),
  detail text,
  proof jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE(actor_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS argocd_operation_recent ON console.argocd_operation(application,created_at DESC);
ALTER TABLE console.argocd_operation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON console.argocd_operation FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON console.argocd_operation TO opensphere_console_backend;
DROP POLICY IF EXISTS console_backend_argocd_operation ON console.argocd_operation;
CREATE POLICY console_backend_argocd_operation ON console.argocd_operation FOR ALL TO opensphere_console_backend USING (true) WITH CHECK (true);
NOTIFY pgrst,'reload schema';
COMMIT;
