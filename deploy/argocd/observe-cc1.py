#!/usr/bin/env python3
"""Read-only CC1 takeover observations. Never reads or exports secret values.

Usage: observe-cc1.py <installation-evidence-directory>
Historical resource samples are observations, not proof of end-user sessions.
"""
import datetime
import hashlib
import json
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

DIRECTORY = Path(__file__).resolve().parent
KUBE = str(DIRECTORY.parent / 'rcc/kubectl-cc1')
ROOT = Path(sys.argv[1])


def observation_baseline():
    # Preserve the original takeover evidence. A later, explicitly authorized
    # feature release records a separate content-bound observation checkpoint.
    descriptor = ROOT / 'evidence/active-observation-baseline.json'
    if not descriptor.exists():
        return {'workloads': ROOT / 'evidence/workloads-before.json',
                'assets': ROOT / 'evidence/public-web-before.json', 'authorization': '47581'}
    value = json.loads(descriptor.read_text())
    authority = value.get('authorization', {}).get('sourceMessage')
    if authority not in ['47598', '47612', '47623', '47645']:
        raise RuntimeError('Unrecognized observation baseline authority')
    if authority == '47612' and value.get('authorization', {}).get('scope') != 'RCC authenticated native Argo CD console access':
        raise RuntimeError('Observation checkpoint exceeds native-console authority')
    if authority == '47623' and value.get('authorization', {}).get('scope') != 'OpenClaw 2026.10.2 update via Argo CD':
        raise RuntimeError('Observation checkpoint exceeds OpenClaw update authority')
    if authority == '47645' and value.get('authorization', {}).get('scope') != 'R2D2 own status and reviewed Ingress deletion capability update':
        raise RuntimeError('Observation checkpoint exceeds capability update authority')
    result = {'authorization': authority}
    for name in ['workloads', 'assets']:
        candidate = (ROOT / value[name]['path']).resolve()
        if not candidate.is_relative_to((ROOT / 'evidence').resolve()):
            raise RuntimeError('Observation baseline must remain inside evidence storage')
        if hashlib.sha256(candidate.read_bytes()).hexdigest() != value[name]['sha256']:
            raise RuntimeError('Observation baseline content changed')
        result[name] = candidate
    return result


def kube(*arguments):
    process = subprocess.run([KUBE, *arguments], capture_output=True, timeout=45)
    if process.returncode:
        raise RuntimeError('Read-only Kubernetes query failed; output withheld')
    return json.loads(process.stdout)


def prometheus(endpoint):
    return kube('get', '--raw', '/api/v1/namespaces/monitoring/services/'
                'http:kps-prometheus:9090/proxy' + endpoint)


def query(expression):
    result = prometheus('/api/v1/query?' + urllib.parse.urlencode({'query': expression}))
    if result.get('status') != 'success':
        raise RuntimeError('Prometheus query did not succeed')
    return result['data']['result']


def observe():
    baseline_paths = observation_baseline()
    failures = []
    applications = kube('-n', 'argocd', 'get', 'applications', '-o', 'json')['items']
    expected_apps = ['rcc-cc1-pilot', 'rcc-cc1-web']
    if baseline_paths['authorization'] in ['47623', '47645']:
        expected_apps += ['rcc-cc1-openclaw-system', 'rcc-cc1-openclaw-personal']
    app_states = []
    for app in applications:
        name = app['metadata']['name']
        if name not in expected_apps:
            continue
        status = app.get('status', {})
        state = {'name': name, 'sync': status.get('sync', {}).get('status'),
                 'health': status.get('health', {}).get('status'),
                 'revision': status.get('sync', {}).get('revision'),
                 'operation': status.get('operationState', {}).get('phase')}
        if state['sync'] != 'Synced' or state['health'] != 'Healthy':
            failures.append('Application is not Synced/Healthy: ' + name)
        if app.get('spec', {}).get('syncPolicy', {}).get('automated') is not None:
            failures.append('Unexpected automatic sync policy: ' + name)
        if app['metadata'].get('finalizers'):
            failures.append('Unexpected Application deletion finalizer: ' + name)
        app_states.append(state)
    if len(app_states) != len(expected_apps):
        failures.append('Expected ' + str(len(expected_apps)) + ' manually managed Applications')

    targets = prometheus('/api/v1/targets')['data']['activeTargets']
    metrics = [{'service': target['labels'].get('service'), 'health': target['health'],
                'errorPresent': bool(target.get('lastError'))} for target in targets
               if target['labels'].get('namespace') == 'argocd']
    if len(metrics) != 3 or any(target['health'] != 'up' for target in metrics):
        failures.append('Argo CD metrics are missing or unavailable')

    pods = []
    for pod in kube('-n', 'argocd', 'get', 'pods', '-o', 'json')['items']:
        if pod['metadata'].get('deletionTimestamp'):
            continue
        states = pod.get('status', {}).get('containerStatuses', [])
        pods.append({'name': pod['metadata']['name'], 'phase': pod['status'].get('phase'),
                     'ready': bool(states) and all(state.get('ready') for state in states),
                     'restarts': sum(state.get('restartCount', 0) for state in states)})
    if len(pods) != 4 or any(not pod['ready'] for pod in pods):
        failures.append('Expected four ready core Argo CD pods')

    assets = []
    for path, original in json.loads(baseline_paths['assets'].read_text()).items():
        with urllib.request.urlopen('https://rcc.cc1.opl.io.kr' + path, timeout=20) as response:
            digest = hashlib.sha256(response.read()).hexdigest()
            assets.append({'path': path, 'status': response.status, 'unchanged': digest == original})
        if digest != original:
            failures.append('Public RCC asset differs from the verified takeover: ' + path)

    baseline = json.loads(baseline_paths['workloads'].read_text())['items']
    live = {(item['kind'], item['metadata']['namespace'], item['metadata']['name']): item
            for item in kube('get', 'deployment,statefulset', '-A', '-o', 'json')['items']}
    unchanged = 0
    runtime_lifecycle = []
    for original in baseline:
        identity = (original['kind'], original['metadata']['namespace'], original['metadata']['name'])
        if identity == ('Deployment', 'polyon-rcc', 'polyon-rcc-web'):
            continue
        current = live.get(identity)
        compared_spec = current.get('spec') if current else None
        # RCC, not Argo, owns this existing personal runtime's 0/1 lifecycle.
        # A real conversation may start it after the engine update. Do not
        # rebaseline or ignore images, configuration, volumes or identity.
        if (baseline_paths['authorization'] in ['47623', '47645'] and
                identity == ('Deployment', 'polyon-rcc-agent', 'oc-237297c36d952897c422') and
                current and current['metadata']['uid'] == original['metadata']['uid'] and
                all(item['metadata'].get('annotations', {}).get('rcc.polyon.io/engine-image-owner') == 'argocd'
                    and item['metadata'].get('labels', {}).get('app.kubernetes.io/managed-by') == 'polyon-rcc-backend'
                    for item in [original, current]) and
                original['metadata'].get('labels', {}).get('rcc.polyon.io/agent-user') and
                current['metadata'].get('labels', {}).get('rcc.polyon.io/agent-user') == original['metadata'].get('labels', {}).get('rcc.polyon.io/agent-user') and
                original['spec'].get('replicas') in [0, 1] and current['spec'].get('replicas') in [0, 1]):
            compared_spec = {**current['spec'], 'replicas': original['spec']['replicas']}
            runtime_lifecycle.append({'name': identity[2], 'baselineReplicas': original['spec']['replicas'],
                                      'currentReplicas': current['spec']['replicas'], 'owner': 'rcc'})
        if not current or current['metadata']['uid'] != original['metadata']['uid'] or compared_spec != original['spec']:
            failures.append('Non-adopted workload differs from baseline: ' + '/'.join(identity))
        else:
            unchanged += 1

    resource_samples = {expression: query(expression) for expression in [
        'sum(container_memory_working_set_bytes{namespace="argocd",container!="",container!="POD"})',
        'sum(rate(container_cpu_usage_seconds_total{namespace="argocd",container!="",container!="POD"}[5m]))',
        'min_over_time(up{namespace="argocd",service=~"argocd-metrics|argocd-server-metrics|argocd-repo-server"}[24h])',
        'count_over_time(up{namespace="argocd",service=~"argocd-metrics|argocd-server-metrics|argocd-repo-server"}[24h])',
        'ALERTS{alertname=~"RccArgo.*",alertstate="firing"}',
    ]}
    started = datetime.datetime.fromisoformat(json.loads((ROOT / 'evidence/web-sync-start.json').read_text())['startedAt'])
    now = datetime.datetime.now(datetime.timezone.utc)
    if now - started >= datetime.timedelta(hours=24):
        samples = resource_samples['count_over_time(up{namespace="argocd",service=~"argocd-metrics|argocd-server-metrics|argocd-repo-server"}[24h])']
        if len(samples) != 3 or any(float(sample['value'][1]) < 24 * 3600 / 30 * 0.95 for sample in samples):
            failures.append('24-hour metrics sample coverage is below the 95% observation threshold')
    if resource_samples['ALERTS{alertname=~"RccArgo.*",alertstate="firing"}']:
        failures.append('An Argo CD alert is firing')
    return {'observedAt': now.isoformat(), 'elapsedSinceWebTakeoverHours': round((now - started).total_seconds() / 3600, 3),
            'baselineAuthorizationMessage': baseline_paths['authorization'],
            'observation24HoursElapsed': now - started >= datetime.timedelta(hours=24),
            'applications': app_states, 'metrics': metrics, 'pods': pods,
            'publicAssets': assets, 'unchangedOtherWorkloads': unchanged,
            'rccOwnedRuntimeLifecycle': runtime_lifecycle,
            'resourceSamples': resource_samples, 'failures': failures,
            'authenticatedUserJourneyVerified': False}


stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
output = ROOT / 'evidence/observations' / (stamp + '.json')
output.parent.mkdir(parents=True, exist_ok=True)
try:
    result = observe()
except Exception as error:
    result = {'observedAt': stamp, 'failures': ['Observation failed: ' + type(error).__name__],
              'observation24HoursElapsed': False}
output.write_text(json.dumps(result, indent=2) + '\n')
(ROOT / 'evidence/observation-latest.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps({'report': str(output), 'elapsedHours': result.get('elapsedSinceWebTakeoverHours'),
                  'observation24HoursElapsed': result['observation24HoursElapsed'],
                  'failureCount': len(result['failures']), 'failures': result['failures']}))
raise SystemExit(1 if result['failures'] else 0)
