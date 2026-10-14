#!/usr/bin/env python3
"""Register CC1's independent Okta OIDC app with the local GoTrue authority."""
import json
import pathlib
import re
import shlex
import subprocess
import sys


def read_env(path):
    values = {}
    for line in pathlib.Path(path).read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        match = re.fullmatch(r'([A-Z][A-Z0-9_]*)=(.*)', line)
        if not match or match.group(1) in values:
            raise ValueError('invalid or duplicate Okta environment setting')
        value = match.group(2)
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
            value = value[1:-1]
        values[match.group(1)] = value
    return values


env = read_env(sys.argv[1] if len(sys.argv) > 1 else 'okta.env')
for required in ('OKTA_ISSUER', 'OKTA_CLIENT_ID', 'OKTA_CLIENT_SECRET', 'OKTA_SCOPES', 'OKTA_REDIRECT_URI'):
    if not env.get(required):
        raise SystemExit(f'{required} missing')
if env['OKTA_REDIRECT_URI'] != 'https://rcc.opl.io.kr/auth/v1/callback':
    raise SystemExit('central RCC Okta callback mismatch')
provider = {
    'provider_type': 'oidc',
    'identifier': 'custom:okta',
    'name': 'Okta RCC',
    'client_id': env['OKTA_CLIENT_ID'],
    'client_secret': env['OKTA_CLIENT_SECRET'],
    'issuer': env['OKTA_ISSUER'],
    'scopes': env['OKTA_SCOPES'].split(),
    'pkce_enabled': True,
    'enabled': True,
}

# This program is sent to the host as code only. The credential JSON goes over
# SSH stdin; no secret is placed in argv, source control, or command output.
remote = r'''
import base64, json, subprocess, sys, urllib.error, urllib.request
def kubectl(*args):
    return subprocess.check_output(['sudo','k3s','kubectl','-n','polyon-rcc-data',*args], text=True).strip()
service_key = base64.b64decode(kubectl('get','secret','polyon-supabase-secrets','-o','jsonpath={.data.service-role-key}')).decode()
service_ip = kubectl('get','svc','polyon-supabase-auth','-o','jsonpath={.spec.clusterIP}')
provider = json.load(sys.stdin)
def request(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request('http://' + service_ip + ':9999' + path, data=data, method=method,
        headers={'Authorization':'Bearer ' + service_key, 'apikey':service_key,
                 'Content-Type':'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        try: details = json.load(error)
        except Exception: details = {}
        code = details.get('error_code') or details.get('code') or 'unknown'
        raise RuntimeError('GoTrue custom provider HTTP ' + str(error.code) + ' (' + str(code) + ')')
status, body = request('GET','/admin/custom-providers/')
existing = body if isinstance(body, list) else body.get('providers', [])
for item in existing:
    if item.get('identifier') == 'custom:okta':
        if item.get('client_id') != provider['client_id'] or item.get('issuer') != provider['issuer']:
            raise RuntimeError('existing CC1 Okta provider has different issuer or client ID')
        print('CC1 Okta provider already registered')
        sys.exit(0)
request('POST','/admin/custom-providers/',provider)
print('CC1 Okta provider registered')
'''
command = 'python3 -c ' + shlex.quote(remote)
result = subprocess.run(['ssh', '-o', 'BatchMode=yes', 'cc1-k3s', command],
                        input=json.dumps(provider), text=True, capture_output=True, timeout=45)
if result.returncode:
    # Do not echo remote HTTP bodies or process input: they may contain secrets.
    raise SystemExit('CC1 Okta registration failed: ' + (result.stderr.strip().splitlines()[-1] if result.stderr.strip() else 'remote error'))
print(result.stdout.strip())
