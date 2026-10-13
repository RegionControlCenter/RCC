#!/usr/bin/env python3
"""Private-loopback Argo CD operator access; never print credentials.

Usage: operator-api.py bootstrap | request METHOD /api/path [json-file]
The SSH forwarding connection to CC1 must already be active.
"""
import base64
import json
import os
import secrets
import ssl
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

DIRECTORY = Path(__file__).resolve().parent
KUBE = str(DIRECTORY.parent / 'rcc/kubectl-cc1')
SECURE = Path('/Users/jupiter/.openclaw/secure/argocd-cc1-20261013')
TOKEN = SECURE / 'operator-session.json'
URL = 'https://127.0.0.1:18080'
# Only the private SSH-authenticated loopback tunnel uses bootstrap self-signed TLS.
TLS = ssl._create_unverified_context()


def kube(*args, payload=None):
    result = subprocess.run([KUBE, *args], input=payload, capture_output=True)
    if result.returncode:
        raise RuntimeError('Kubernetes credential operation failed; output redacted')
    return result.stdout


def api(method, endpoint, payload=None, token=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    request = urllib.request.Request(URL + endpoint, method=method, headers=headers,
        data=json.dumps(payload).encode() if payload is not None else None)
    try:
        with urllib.request.urlopen(request, context=TLS, timeout=45) as response:
            body = response.read()
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as error:
        raise RuntimeError('Argo CD API HTTP ' + str(error.code) + ': ' + endpoint) from None


if sys.argv[1] == 'bootstrap':
    version = api('GET', '/api/version').get('Version')
    if version != 'v3.5.5':
        raise RuntimeError('Unexpected Argo CD server version')
    raw = kube('-n', 'argocd', 'get', 'secret', 'rcc-argocd-operator',
               '--ignore-not-found', '-o', 'json')
    if raw.strip():
        data = json.loads(raw)['data']
        password = base64.b64decode(data['password']).decode()
    else:
        # Argo CD 3.5 defaults to the 8–32 character password pattern.
        password = secrets.token_urlsafe(20)
        obj = {'apiVersion': 'v1', 'kind': 'Secret', 'metadata': {
            'name': 'rcc-argocd-operator', 'namespace': 'argocd',
            'labels': {'rcc.polyon.io/secret-scope': 'private-bootstrap-operator'}},
            'type': 'Opaque', 'stringData': {'username': 'admin', 'password': password}}
        kube('create', '-f', '-', payload=json.dumps(obj).encode())
    changed = False
    try:
        session = api('POST', '/api/v1/session', {'username': 'admin', 'password': password})
    except RuntimeError:
        seed = json.loads(kube('-n', 'argocd', 'get', 'secret',
                              'argocd-initial-admin-secret', '-o', 'json'))
        initial = base64.b64decode(seed['data']['password']).decode()
        old = api('POST', '/api/v1/session', {'username': 'admin', 'password': initial})['token']
        api('PUT', '/api/v1/account/password', {'name': 'admin',
            'currentPassword': initial, 'newPassword': password}, old)
        session = api('POST', '/api/v1/session', {'username': 'admin', 'password': password})
        changed = True
    SECURE.mkdir(mode=0o700, parents=True, exist_ok=True)
    TOKEN.write_text(json.dumps({'token': session['token'], 'server': URL}) + '\n')
    TOKEN.chmod(0o600)
    # Remove only our newly generated initial-password copy after successful login.
    kube('-n', 'argocd', 'delete', 'secret', 'argocd-initial-admin-secret', '--ignore-not-found')
    print(json.dumps({'version': version, 'privateLoginVerified': True,
        'passwordRotated': changed, 'passwordSecret': 'argocd/rcc-argocd-operator',
        'initialPasswordCopyRemoved': True, 'sessionFile': str(TOKEN)}))
elif sys.argv[1] == 'request':
    method, endpoint = sys.argv[2:4]
    if not endpoint.startswith('/api/'):
        raise RuntimeError('Only Argo CD API paths are allowed')
    if endpoint.startswith('/api/v1/session') or endpoint.startswith('/api/v1/settings'):
        raise RuntimeError('Credential-bearing API output is not supported')
    payload = json.loads(Path(sys.argv[4]).read_text()) if len(sys.argv) > 4 else None
    token = json.loads(TOKEN.read_text())['token']
    value = api(method, endpoint, payload, token)
    # Callers may request resource metadata; never support credential/session export.
    print(json.dumps(value))
else:
    raise SystemExit('Usage: operator-api.py bootstrap | request METHOD /api/path [json-file]')
