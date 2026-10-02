#!/usr/bin/env python3
"""One-time CC1 local administrator enrollment; never opens public bootstrap."""
import json
import os
import pathlib
import re
import secrets
import shlex
import subprocess

password_file = pathlib.Path.home() / '.config/polyon/cc1/local-admin-password'
password_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
if password_file.exists():
    password = password_file.read_text().strip()
else:
    password = secrets.token_urlsafe(36)
    fd = os.open(password_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as stream:
        stream.write(password + '\n')

payload = {
    'email': 'admin@opl.io.kr',
    'password': password,
    'display_name': 'PolyON RCC CC1 Local Administrator',
    'username': 'polyon-admin',
}

remote = r"""
import base64, json, re, subprocess, sys, urllib.error, urllib.request
def k(*args, input=None):
    return subprocess.check_output(['sudo','k3s','kubectl','-n','polyon-rcc-data',*args], input=input, text=True).strip()
key = base64.b64decode(k('get','secret','polyon-supabase-secrets','-o','jsonpath={.data.service-role-key}')).decode()
ip = k('get','svc','polyon-supabase-auth','-o','jsonpath={.spec.clusterIP}')
data = json.load(sys.stdin)
def call(method, path, body=None):
    req = urllib.request.Request('http://' + ip + ':9999' + path,
      data=json.dumps(body).encode() if body is not None else None, method=method,
      headers={'authorization':'Bearer ' + key,'apikey':key,'content-type':'application/json'})
    with urllib.request.urlopen(req, timeout=15) as result: return json.load(result)
users = call('GET','/admin/users').get('users',[])
existing = [u for u in users if (u.get('email') or '').lower() == data['email']]
if len(existing) > 1: raise RuntimeError('duplicate local administrator identity')
if existing:
    user = existing[0]
else:
    user = call('POST','/admin/users',{
        'email':data['email'],'password':data['password'],'email_confirm':True,
        'user_metadata':{'display_name':data['display_name'],'preferred_username':data['username']}})
uid = user.get('id')
if not uid or not re.fullmatch(r'[0-9a-fA-F-]{36}',uid): raise RuntimeError('invalid GoTrue user ID')
sql = '''BEGIN;
INSERT INTO console.operator (user_id,status,display_name) VALUES ('%s','active','PolyON RCC CC1 Local Administrator')
  ON CONFLICT (user_id) DO NOTHING;
INSERT INTO console.operator_role (user_id,role_id,reason)
  SELECT '%s',id,'CC1 local administrator enrollment' FROM console.role WHERE code='console-admins'
  ON CONFLICT (user_id,role_id) DO NOTHING;
INSERT INTO console.operator_control_center (user_id,control_center_id,access_level,reason)
  VALUES ('%s','cc1','admin','CC1 local administrator enrollment')
  ON CONFLICT (user_id,control_center_id) DO NOTHING;
COMMIT;''' % (uid,uid,uid)
result = subprocess.run(['sudo','k3s','kubectl','-n','polyon-rcc-data','exec','-i','polyon-supabase-postgres-0',
  '--','sh','-ec','PGPASSWORD="$POSTGRES_PASSWORD" exec psql -h 127.0.0.1 -U supabase_admin -d postgres -v ON_ERROR_STOP=1'],
  input=sql,text=True,capture_output=True,timeout=20)
if result.returncode: raise RuntimeError('local admin role enrollment failed')
print('CC1 local administrator provisioned' if not existing else 'CC1 local administrator already present')
"""

result = subprocess.run(['ssh', '-o', 'BatchMode=yes', 'cc1-k3s', 'python3 -c ' + shlex.quote(remote)],
                        input=json.dumps(payload), text=True, capture_output=True, timeout=50)
if result.returncode:
    raise SystemExit('CC1 local administrator provisioning failed: ' +
                     (result.stderr.strip().splitlines()[-1] if result.stderr.strip() else 'remote error'))
print(result.stdout.strip())
print('Credential stored locally at ' + str(password_file))
