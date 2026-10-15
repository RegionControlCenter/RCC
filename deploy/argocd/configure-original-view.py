#!/usr/bin/env python3
"""Merge original-screen GET permissions only; never bootstrap/rotate a token."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
KUBE = ROOT / 'deploy/rcc/kubectl-cc1'
POLICY = Path(__file__).parent / 'cc1/rcc-original-view-policy.txt'
RESOURCES = {'applications', 'applicationsets', 'projects', 'repositories', 'clusters', 'certificates', 'gpgkeys', 'accounts'}


def reviewed_lines():
    lines = [line.strip() for line in POLICY.read_text().splitlines() if line.strip()]
    for line in lines:
        fields = [part.strip() for part in line.split(',')]
        if len(fields) != 6 or fields[:2] != ['p', 'role:rcc-native-view'] or fields[2] not in RESOURCES or fields[3] != 'get' or fields[5] != 'allow':
            raise RuntimeError('Only the reviewed original-view GET rules are accepted')
        if fields[2] in {'applications', 'applicationsets'} and fields[4] not in {'rcc-platform/*', 'rcc-openclaw-updates/*'}:
            raise RuntimeError('Application read scope must remain in the two existing projects')
    return lines


def plan(current):
    if current.get('metadata', {}).get('name') != 'argocd-rbac-cm' or current['metadata'].get('namespace') != 'argocd':
        raise RuntimeError('Unexpected policy identity')
    data = current.get('data', {})
    if data.get('policy.default') != 'role:rcc-none' or data.get('policy.matchMode', 'glob') != 'glob':
        raise RuntimeError('Existing default/matching policy must be preserved')
    old = data.get('policy.csv', '')
    existing = {line.strip() for line in old.splitlines()}
    additions = [line for line in reviewed_lines() if line not in existing]
    merged = old + ('' if not old or old.endswith('\n') else '\n') + '\n'.join(additions) + '\n' if additions else old
    return additions, [
        {'op': 'test', 'path': '/metadata/uid', 'value': current['metadata']['uid']},
        {'op': 'test', 'path': '/metadata/resourceVersion', 'value': current['metadata']['resourceVersion']},
        {'op': 'test', 'path': '/data/policy.csv', 'value': old},
        {'op': 'replace', 'path': '/data/policy.csv', 'value': merged},
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backup', type=Path, required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    current = json.loads(subprocess.check_output([str(KUBE), '-n', 'argocd', 'get', 'configmap', 'argocd-rbac-cm', '-o', 'json'], timeout=40))
    additions, operations = plan(current)
    args.backup.parent.mkdir(parents=True, exist_ok=True)
    if not args.backup.exists():
        with os.fdopen(os.open(args.backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as file:
            json.dump(current, file, indent=2)
    result = {'addedRules': additions, 'writeRulesAdded': 0, 'credentialChanges': False, 'applied': False,
              'beforePolicySha256': hashlib.sha256(current['data']['policy.csv'].encode()).hexdigest()}
    if additions:
        subprocess.check_output([str(KUBE), '-n', 'argocd', 'patch', 'configmap', 'argocd-rbac-cm', '--type=json',
                                 '--patch', json.dumps(operations), *([] if args.apply else ['--dry-run=server'])], timeout=40)
        result['applied'] = args.apply
    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
