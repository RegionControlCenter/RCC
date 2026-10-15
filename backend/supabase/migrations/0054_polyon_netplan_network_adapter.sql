-- Netplan changes use the existing typed operation, approval, policy and
-- rollback contract. This only extends the adapter discriminator; it grants
-- no host, role or operation authority and does not rewrite historical work.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE console.host_operation DROP CONSTRAINT IF EXISTS host_operation_adapter_check;
ALTER TABLE console.host_operation ADD CONSTRAINT host_operation_adapter_check
  CHECK (adapter IS NULL OR adapter IN ('NetworkManager', 'netplan', 'systemd-mount', 'rpm-ostree', 'bootc'));
COMMIT;
