#!/usr/bin/env python3
"""Add project-scoped repository read access and native-view metadata access.

Reuse the existing restricted reader without broadening its original project
scope or exporting any credential. Never replace an existing mismatched Secret.
"""
import base64
import json
import subprocess
import sys
from pathlib import Path
if sys.argv[1:] != ['47623']:
    raise SystemExit('Explicit OpenClaw Argo update authorization 47623 is required')
kube = str(Path(__file__).resolve().parent.parent / 'rcc/kubectl-cc1')
source_name = 'rcc-gitops-repository'
target_name = 'rcc-gitops-openclaw-repository'
source = json.loads(subprocess.check_output([kube, '-n', 'argocd', 'get', 'secret', source_name, '-o', 'json']))
source_data = source.get('data', {})
expected_url = 'http://polyon-gitea.polyon-rcc-change.svc.cluster.local:3000/polyon/rcc-gitops.git'
if (set(source_data) != {'password', 'project', 'type', 'url', 'username'} or
        base64.b64decode(source_data['project']).decode() != 'rcc-platform' or
        base64.b64decode(source_data['url']).decode() != expected_url or
        base64.b64decode(source_data['type']).decode() != 'git' or
        base64.b64decode(source_data['username']).decode() != 'rcc-argocd-read'):
    raise SystemExit('Unexpected source repository credential scope; refusing changes')
target_data = {**source_data, 'project': base64.b64encode(b'rcc-openclaw-updates').decode()}
existing = subprocess.run([kube, '-n', 'argocd', 'get', 'secret', target_name,
                           '--ignore-not-found', '-o', 'json'], capture_output=True, check=True).stdout
created = not existing.strip()
if created:
    secret = {'apiVersion': 'v1', 'kind': 'Secret', 'type': 'Opaque',
              'metadata': {'name': target_name, 'namespace': 'argocd',
                           'labels': {'argocd.argoproj.io/secret-type': 'repository',
                                      'rcc.polyon.io/secret-scope': 'openclaw-update-reader'},
                           'annotations': {'rcc.polyon.io/authorization': '47623'}},
              'data': target_data}
    result = subprocess.run([kube, 'create', '-f', '-'], input=json.dumps(secret).encode(),
                            capture_output=True)
    if result.returncode:
        raise SystemExit('Project-scoped repository credential creation failed; output redacted')
else:
    target = json.loads(existing)
    if (target.get('data') != target_data or
            target['metadata'].get('labels', {}).get('argocd.argoproj.io/secret-type') != 'repository'):
        raise SystemExit('Existing update credential differs; refusing replacement')
source_after = json.loads(subprocess.check_output([kube, '-n', 'argocd', 'get', 'secret', source_name, '-o', 'json']))
if source_after['metadata']['uid'] != source['metadata']['uid'] or source_after.get('data') != source_data:
    raise SystemExit('Original repository credential changed during setup')
current = json.loads(subprocess.check_output([kube, '-n', 'argocd', 'get', 'configmap', 'argocd-rbac-cm', '-o', 'json']))
lines = current['data'].get('policy.csv', '').splitlines()
added = [f'p, role:rcc-native-view, applications, get, rcc-openclaw-updates/rcc-cc1-openclaw-{name}, allow' for name in ['system', 'personal']]
added.append('p, role:rcc-native-view, projects, get, rcc-openclaw-updates, allow')
changed = [line for line in added if line not in lines]
if changed:
    value = '\n'.join(lines + changed) + '\n'
    patch = [{'op': 'test', 'path': '/metadata/resourceVersion', 'value': current['metadata']['resourceVersion']},
             {'op': 'replace', 'path': '/data/policy.csv', 'value': value}]
    subprocess.run([kube, '-n', 'argocd', 'patch', 'configmap', 'argocd-rbac-cm', '--type=json', '--patch', json.dumps(patch)], check=True, capture_output=True)
print(json.dumps({'authorization': '47623', 'repositoryCredential': target_name,
                  'repositoryProject': 'rcc-openclaw-updates', 'repositoryCredentialCreated': created,
                  'originalRepositoryCredentialPreserved': True,
                  'addedReadPermissions': len(changed), 'syncDeleteExecGranted': False,
                  'originalPermissionsPreserved': True}))
