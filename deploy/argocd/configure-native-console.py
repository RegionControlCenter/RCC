#!/usr/bin/env python3
"""Configure an API-key-only native reader; credentials never go to stdout.

The private SSH tunnel/operator session must already exist. This does not expose
Argo directly, enable password login, grant sync, or modify controller ownership.
"""
import base64
import json
import secrets
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

DIRECTORY = Path(__file__).resolve().parent
KUBE = str(DIRECTORY.parent / 'rcc/kubectl-cc1')
PRIVATE = Path('/Users/jupiter/.openclaw/secure/argocd-cc1-20261013/operator-session.json')
URL = 'https://127.0.0.1:18080'
ACCOUNT = 'rcc-console'
TLS = ssl._create_unverified_context()  # Private SSH-authenticated loopback only.
LINES = [
    'p, role:rcc-native-view, applications, get, rcc-platform/rcc-cc1-web, allow',
    'p, role:rcc-native-view, applications, get, rcc-platform/rcc-cc1-pilot, allow',
    'p, role:rcc-native-view, logs, get, rcc-platform/rcc-cc1-web, allow',
    'p, role:rcc-native-view, logs, get, rcc-platform/rcc-cc1-pilot, allow',
    'p, role:rcc-native-view, projects, get, rcc-platform, allow',
    'g, rcc-console, role:rcc-native-view',
]


def kube(*args, payload=None):
    result = subprocess.run([KUBE, *args], input=payload, capture_output=True)
    if result.returncode:
        raise RuntimeError('Kubernetes native-console configuration failed; output redacted')
    return result.stdout


def get(kind, name, namespace='argocd', optional=False):
    raw = kube('-n', namespace, 'get', kind, name, *(['--ignore-not-found'] if optional else []), '-o', 'json')
    return json.loads(raw) if raw.strip() else None


def merge_cm(name, updates):
    current = get('configmap', name)
    operations = [{'op': 'test', 'path': '/metadata/resourceVersion', 'value': current['metadata']['resourceVersion']}]
    for field, value in updates.items():
        if current.get('data', {}).get(field) == value:
            continue
        operations.append({'op': 'add', 'path': '/data/' + field.replace('~', '~0').replace('/', '~1'), 'value': value})
    if len(operations) > 1:
        kube('-n', 'argocd', 'patch', 'configmap', name, '--type=json', '--patch', json.dumps(operations))


def api(method, path, token, body=None):
    req = urllib.request.Request(URL + path, method=method,
        headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'},
        data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, context=TLS, timeout=20) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, {}


def main():
    if len(sys.argv) != 2 or sys.argv[1] != '47612':
        raise RuntimeError('Explicit native-console authorization Telegram 47612 is required')
    operator = json.loads(PRIVATE.read_text())['token']
    status, version = api('GET', '/api/version', operator)
    if status != 200 or version.get('Version') != 'v3.5.5':
        raise RuntimeError('Unexpected native Argo server/version')
    cm = get('configmap', 'argocd-cm')
    capability = cm.get('data', {}).get('accounts.' + ACCOUNT)
    if capability is not None and capability != 'apiKey':
        raise RuntimeError('Existing console account has different capabilities; refusing overwrite')
    merge_cm('argocd-cm', {'accounts.' + ACCOUNT: 'apiKey', 'accounts.' + ACCOUNT + '.enabled': 'true'})
    rbac = get('configmap', 'argocd-rbac-cm')
    if rbac.get('data', {}).get('policy.default') != 'role:rcc-none':
        raise RuntimeError('Native read access requires the restricted existing default policy')
    old = rbac['data'].get('policy.csv', '')
    existing = set(line.strip() for line in old.splitlines())
    for line in existing:
        if ('role:rcc-native-view' in line or ', rcc-console,' in line) and line not in LINES:
            raise RuntimeError('Unexpected existing native reader policy; refusing overwrite')
    additions = [line for line in LINES if line not in existing]
    if additions:
        merge_cm('argocd-rbac-cm', {'policy.csv': old.rstrip() + '\n' + '\n'.join(additions) + '\n'})
    for attempt in range(20):
        status, account = api('GET', '/api/v1/account/' + ACCOUNT, operator)
        if status == 200 and 'apiKey' in account.get('capabilities', []):
            break
        time.sleep(1)
    else:
        raise RuntimeError('Native reader account was not observed; no access secret created')
    secret = get('secret', 'rcc-argocd-console', namespace='polyon-rcc', optional=True)
    created = False
    if secret:
        if set(secret.get('data', {})) != {'argo-token', 'session-key', 'ca.crt'}:
            raise RuntimeError('Existing bridge credential has unexpected keys')
        reader = base64.b64decode(secret['data']['argo-token']).decode()
    else:
        status, result = api('POST', '/api/v1/account/' + ACCOUNT + '/token', operator,
            {'expiresIn': 90 * 24 * 3600, 'id': 'rcc-native-console-20261013-47612'})
        if status != 200 or not result.get('token'):
            raise RuntimeError('Native reader token creation failed')
        reader = result['token']
        # Keep the credential in a Kubernetes Secret, never in a Git manifest.
        argo = get('secret', 'argocd-secret')
        value = {'apiVersion': 'v1', 'kind': 'Secret', 'type': 'Opaque', 'metadata': {
            'name': 'rcc-argocd-console', 'namespace': 'polyon-rcc',
            'labels': {'rcc.polyon.io/secret-scope': 'argocd-native-read-bridge'}},
            'stringData': {'argo-token': reader, 'session-key': secrets.token_hex(32),
                'ca.crt': base64.b64decode(argo['data']['tls.crt']).decode()}}
        kube('create', '-f', '-', payload=json.dumps(value).encode())
        created = True
    status, apps = api('GET', '/api/v1/applications', reader)
    names = sorted(item['metadata']['name'] for item in apps.get('items', []))
    if status != 200 or names != ['rcc-cc1-pilot', 'rcc-cc1-web']:
        raise RuntimeError('Native reader visibility differs from the approved two applications')
    checks = []
    for resource, action, obj, expected in [
        ('applications', 'get', 'rcc-platform/rcc-cc1-web', 'yes'),
        ('applications', 'get', 'rcc-platform/rcc-cc1-pilot', 'yes'),
        ('logs', 'get', 'rcc-platform/rcc-cc1-web', 'yes'),
        ('projects', 'get', 'rcc-platform', 'yes'),
        ('applications', 'get', 'rcc-platform/not-approved', 'no'),
        ('applications', 'sync', 'rcc-platform/rcc-cc1-web', 'no'),
        ('applications', 'delete', 'rcc-platform/rcc-cc1-web', 'no'),
        ('applications', 'create', 'rcc-platform/new-app', 'no'),
        ('exec', 'create', 'rcc-platform/rcc-cc1-web', 'no'),
        ('accounts', 'update', 'admin', 'no'),
    ]:
        status, result = api('GET', '/api/v1/account/can-i/' + resource + '/' + action + '/' + obj, reader)
        passed = status == 200 and result.get('value') == expected
        checks.append({'resource': resource, 'action': action, 'object': obj, 'expected': expected, 'passed': passed})
    if not all(item['passed'] for item in checks):
        raise RuntimeError('Native reader permission proof failed')
    claims = json.loads(base64.urlsafe_b64decode(reader.split('.')[1] + '==='))
    print(json.dumps({'version': version['Version'], 'sourceMessage': '47612', 'account': ACCOUNT,
        'passwordLoginEnabled': False, 'credentialCreated': created, 'applications': names,
        'tokenExpiresAtUnix': claims.get('exp'), 'checks': checks, 'passed': len(checks),
        'credentialSecret': 'polyon-rcc/rcc-argocd-console'}))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Do not print HTTP bodies, exception arguments or credentials.
        message = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        raise SystemExit('Native console setup failed: ' + message)
