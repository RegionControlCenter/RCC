#!/usr/bin/env python3
"""Bounded check of the actual Argo operation and revision, not old rollout state."""
import json
import ssl
import sys
import time
import urllib.request
from pathlib import Path

name, revision, expected_health = sys.argv[1:4]
token = json.loads(Path('/Users/jupiter/.openclaw/secure/argocd-cc1-20261013/operator-session.json').read_text())['token']
deadline = time.monotonic() + 55
last = None
while time.monotonic() < deadline:
    request = urllib.request.Request('https://127.0.0.1:18080/api/v1/applications/' + name,
        headers={'Authorization': 'Bearer ' + token})
    with urllib.request.urlopen(request, context=ssl._create_unverified_context(), timeout=10) as response:
        value = json.load(response)
    status = value.get('status', {})
    operation = status.get('operationState', {})
    state = {'name': name, 'operationPhase': operation.get('phase'),
        'operationRevision': operation.get('syncResult', {}).get('revision'),
        'health': status.get('health', {}).get('status'), 'sync': status.get('sync', {}).get('status')}
    if state['operationRevision'] == revision and state['health'] == expected_health and (
            state['operationPhase'] == 'Succeeded' or expected_health == 'Degraded'):
        print(json.dumps(state)); break
    if state != last:
        print(json.dumps(state), flush=True); last = state
    time.sleep(3)
else:
    raise SystemExit('Expected exact-revision health was not observed within the bounded wait')
