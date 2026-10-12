\set ON_ERROR_STOP on
BEGIN;
INSERT INTO console.host_operation_type(operation,risk_level,requires_second_person,requires_maintenance,required_permission,max_lease_seconds,description,requires_policy,requires_rollback)
VALUES('k3s.configure','high',true,true,'console.hosts.operate',900,'Bounded managed k3s drop-in configuration with pre-state digest, maintenance, durable rollback and node readiness verification.',true,true)
ON CONFLICT(operation) DO UPDATE SET risk_level='high',requires_second_person=true,requires_maintenance=true,required_permission='console.hosts.operate',max_lease_seconds=900,requires_policy=true,requires_rollback=true;
NOTIFY pgrst,'reload schema';
COMMIT;
