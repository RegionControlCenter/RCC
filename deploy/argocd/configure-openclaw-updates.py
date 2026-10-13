#!/usr/bin/env python3
"""Add only native-view access to the two explicitly requested engine updates."""
import json
import subprocess
import sys
from pathlib import Path
if sys.argv[1:] != ['47623']:
    raise SystemExit('Explicit OpenClaw Argo update authorization 47623 is required')
kube = str(Path(__file__).resolve().parent.parent / 'rcc/kubectl-cc1')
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
print(json.dumps({'authorization': '47623', 'addedReadPermissions': len(changed), 'syncDeleteExecGranted': False, 'originalPermissionsPreserved': True}))
