#!/usr/bin/env python3
"""Run on CC1 with the bootstrap operator's Kubernetes access.

Create dedicated bot identities and the private delivery repository without
replacing RCC's original change-control credentials. Tokens remain in a new
Kubernetes Secret; only sanitized verification is printed.
"""
import base64
import json
import subprocess
from pathlib import Path

BACKUP = Path('/var/lib/r2d2-upgrades/argocd-cc1-20261013')
K = ['k3s', 'kubectl']
SECRET = 'rcc-gitops-service-credentials'


def kube(*args, payload=None):
    result = subprocess.run(K + list(args), input=payload, capture_output=True)
    if result.returncode:
        # Generated credentials must not enter command output or transcripts.
        raise RuntimeError('Kubernetes/Gitea bootstrap command failed; inspect protected state')
    return result.stdout


if not (BACKUP / 'restore-verification.json').is_file():
    raise SystemExit('Verified pre-install backup is required')

existing = kube('-n', 'polyon-rcc', 'get', 'secret', SECRET,
                '--ignore-not-found', '-o', 'json')
if existing.strip():
    record = json.loads(existing)
    credentials = {key: base64.b64decode(value).decode()
                   for key, value in record['data'].items()}
else:
    users = kube('-n', 'polyon-rcc-change', 'exec', 'deployment/polyon-gitea',
                 '-c', 'gitea', '--', 'gitea', '--config', '/etc/gitea/app.ini',
                 'admin', 'user', 'list').decode()
    credentials = {}
    for username, scopes, key in [
        ('rcc-argocd-read', 'read:repository', 'reader-token'),
        ('rcc-gitops-publisher', 'read:repository,write:repository', 'publisher-token'),
    ]:
        if not any(username in line.split() for line in users.splitlines()):
            # Gitea 1.26 bots do not accept individual-user password flags.
            kube('-n', 'polyon-rcc-change', 'exec', 'deployment/polyon-gitea',
                 '-c', 'gitea', '--', 'gitea', '--config', '/etc/gitea/app.ini',
                 'admin', 'user', 'create', '--username', username,
                 '--email', username + '@polyon.local', '--user-type', 'bot',
                 '--restricted')
        token = kube('-n', 'polyon-rcc-change', 'exec', 'deployment/polyon-gitea',
                     '-c', 'gitea', '--', 'gitea', '--config', '/etc/gitea/app.ini',
                     'admin', 'user', 'generate-access-token', '--username', username,
                     '--token-name', 'rcc-gitops-bootstrap-20261013',
                     '--scopes', scopes, '--raw').decode().strip().splitlines()[-1]
        if len(token) < 20 or any(ch.isspace() for ch in token):
            raise RuntimeError('Unexpected token format; credential not printed')
        credentials[key] = token
    secret = {
        'apiVersion': 'v1', 'kind': 'Secret',
        'metadata': {'name': SECRET, 'namespace': 'polyon-rcc',
                     'labels': {'rcc.polyon.io/secret-scope': 'gitops-bootstrap-only'}},
        'type': 'Opaque', 'stringData': credentials,
    }
    kube('create', '-f', '-', payload=json.dumps(secret).encode())

# Gitea 1.26.3's CLI leaves MustChangePassword=true on token-only bots even
# though it rejects both password and must-change-password options for bots.
# Its API then refuses all token requests. Repair only these newly provisioned,
# restricted, non-admin bot identities; never change an individual user's flag.
bot_initialization = r'''
BEGIN;
DO $$
BEGIN
  IF (SELECT count(*) FROM "user"
      WHERE lower_name IN ('rcc-argocd-read','rcc-gitops-publisher')
        AND type=4 AND is_active AND NOT is_admin AND is_restricted) <> 2 THEN
    RAISE EXCEPTION 'Unexpected GitOps bot identities; refusing auth-state repair';
  END IF;
END $$;
UPDATE "user" SET must_change_password=false
WHERE lower_name IN ('rcc-argocd-read','rcc-gitops-publisher')
  AND type=4 AND NOT is_admin AND is_restricted AND must_change_password;
COMMIT;
SELECT lower_name,type,is_admin,is_restricted,must_change_password
FROM "user" WHERE lower_name IN ('rcc-argocd-read','rcc-gitops-publisher')
ORDER BY lower_name;
'''
bot_state = kube('-n', 'polyon-rcc-change', 'exec', '-i',
                'deployment/polyon-gitea-postgres', '-c', 'postgres', '--',
                'sh', '-c', 'PGPASSWORD="$POSTGRES_PASSWORD" exec psql '
                '-h 127.0.0.1 -U postgres -d gitea -v ON_ERROR_STOP=1 -At',
                payload=bot_initialization.encode())
verification_path = BACKUP / 'gitops-bot-initialization.txt'
verification_path.write_bytes(bot_state)
verification_path.chmod(0o600)

script = r'''
const fs = require('node:fs');
(async () => {
  const credentials = JSON.parse(fs.readFileSync(0, 'utf8'));
  const base = process.env.GITEA_URL;
  const request = async (method, path, body, token = process.env.GITEA_TOKEN) => {
    const response = await fetch(base + '/api/v1' + path, {
      method, headers: { ...(token ? { Authorization: 'token ' + token } : {}),
                         'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const raw = await response.text(); let value;
    try { value = JSON.parse(raw); } catch { value = {}; }
    return { status: response.status, body: value };
  };
  const must = async (...args) => {
    const response = await request(...args);
    if (response.status >= 300)
      throw new Error(args[0] + ' ' + args[1] + ' HTTP ' + response.status);
    return response.body;
  };
  const before = await must('GET', '/repos/polyon/cc1-config/branches/main');
  const beforeProtection = await must('GET', '/repos/polyon/cc1-config/branch_protections');
  let repository = await request('GET', '/repos/polyon/rcc-gitops');
  if (repository.status === 404) repository = { status: 201, body: await must(
    'POST', '/orgs/polyon/repos', {
      name: 'rcc-gitops', description: 'CC1 RCC reviewed deployment declarations; bootstrap approval Telegram 47581',
      private: true, auto_init: true, default_branch: 'main', trust_model: 'collaboratorcommitter',
    }) };
  if (repository.status >= 300 || !repository.body.private)
    throw new Error('Delivery repository unavailable or not private');
  for (const [name, permission] of [ ['polyon-review', 'write'],
      ['rcc-argocd-read', 'read'], ['rcc-gitops-publisher', 'write'] ])
    await must('PUT', '/repos/polyon/rcc-gitops/collaborators/' + name, { permission });
  const protection = {
    branch_name: 'main', enable_push: false, enable_push_whitelist: false,
    enable_merge_whitelist: true, merge_whitelist_usernames: ['polyon-control'],
    enable_approvals_whitelist: true, approvals_whitelist_username: ['polyon-review'],
    enable_status_check: true, status_check_contexts: ['rcc/delivery-conformance'], required_approvals: 1,
    block_on_rejected_reviews: true, block_on_outdated_branch: true,
    block_on_official_review_requests: true, dismiss_stale_approvals: true,
    require_signed_commits: true, block_admin_merge_override: true,
  };
  const protections = await must('GET', '/repos/polyon/rcc-gitops/branch_protections');
  const exists = protections.some(item => item.branch_name === 'main');
  await must(exists ? 'PATCH' : 'POST', '/repos/polyon/rcc-gitops/branch_protections' +
    (exists ? '/main' : ''), protection);
  const reader = await request('GET', '/repos/polyon/rcc-gitops', undefined, credentials['reader-token']);
  const anonymous = await request('GET', '/repos/polyon/rcc-gitops', undefined, null);
  const other = await request('GET', '/repos/polyon/cc1-config', undefined, credentials['reader-token']);
  const readerWrite = await request('POST', '/repos/polyon/rcc-gitops/branches',
    { new_branch_name: 'reader-denied-probe', old_branch_name: 'main' }, credentials['reader-token']);
  const publisher = await request('GET', '/repos/polyon/rcc-gitops', undefined, credentials['publisher-token']);
  const mainWrite = await request('POST', '/repos/polyon/rcc-gitops/contents/policy/protected-main-probe.txt', {
    branch: 'main', message: 'Negative main write authorization probe',
    content: Buffer.from('must not be written').toString('base64'),
  }, credentials['publisher-token']);
  const checks = { readerRead: reader.status, anonymousRead: anonymous.status,
    readerOtherRepository: other.status, readerWrite: readerWrite.status,
    publisherMainWrite: mainWrite.status, publisherAdmin: publisher.body.permissions?.admin };
  if (reader.status !== 200 || ![403, 404].includes(anonymous.status) ||
      ![403, 404].includes(other.status) || readerWrite.status !== 403 || mainWrite.status !== 403 ||
      publisher.body.permissions?.admin !== false)
    throw new Error('Repository authorization checks failed: ' + JSON.stringify(checks));
  const after = await must('GET', '/repos/polyon/cc1-config/branches/main');
  const afterProtection = await must('GET', '/repos/polyon/cc1-config/branch_protections');
  if (before.commit.id !== after.commit.id || JSON.stringify(beforeProtection) !== JSON.stringify(afterProtection))
    throw new Error('Original repository drift detected');
  const finalProtection = await must('GET', '/repos/polyon/rcc-gitops/branch_protections');
  console.log(JSON.stringify({ repository: 'polyon/rcc-gitops', private: true,
    originalHead: after.commit.id, originalUnchanged: true, checks,
    protection: finalProtection.map(item => ({ branch: item.branch_name,
      directPush: item.enable_push, signed: item.require_signed_commits,
      requiredApprovals: item.required_approvals, statusChecks: item.enable_status_check,
      contexts: item.status_check_contexts, blockAdmin: item.block_admin_merge_override })) }));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
'''
result = subprocess.run(K + ['-n', 'polyon-rcc', 'exec', '-i',
    'deployment/polyon-rcc-backend', '-c', 'api', '--', 'node', '-e', script],
    input=json.dumps(credentials).encode(), capture_output=True, timeout=90)
if result.returncode:
    print(result.stderr.decode()[-1800:])
    raise SystemExit(result.returncode)
verification = json.loads(result.stdout)
target = BACKUP / 'gitea-setup-verification.json'
target.write_text(json.dumps(verification, indent=2) + '\n')
target.chmod(0o600)
print(json.dumps(verification))
