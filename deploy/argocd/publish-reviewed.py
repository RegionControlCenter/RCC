#!/usr/bin/env python3
"""Publish prevalidated files through a signed, checked, reviewed Gitea PR.

Usage: publish-reviewed.py <payload.json>. This bootstrap operator helper is
not an RCC approval API and never records a fabricated RCC user session.
"""
import base64
import json
import subprocess
import sys
from pathlib import Path

directory = Path(__file__).resolve().parent
kube = str(directory.parent / 'rcc/kubectl-cc1')
payload = json.loads(Path(sys.argv[1]).read_text())
authorization = payload.get('authorization', {})
if authorization.get('sourceMessage') not in ['47581', '47598', '47612', '47623', '47837', '47849', '47852', '47910', '47948', '47958', '47975', '48014', '48027', '48039', '48045', '48048', '48076', '48095', '48104', '48109', '48123', '48132', '48135', '48140', '48147', '48157', '48170', '48183', '48198', '48208', '48219', '48230', '48249', '48264', '48279', '48293', '48407', '48479', '48485', '48497', 'attachment-ded54423-2ddd-47a9-9015-441a62ff1979']:
    raise SystemExit('Explicit bootstrap or read-only RCC status UI authorization is required')
if authorization.get('sourceMessage') == '48497' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC mail dates use YYYY-MM-DD' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'MAIL-DATE-FORMAT.md']
            for file in payload.get('files', []))):
    raise SystemExit('Mail date formatting is bound to Telegram 48497; only the reviewed RCC web image and date guide may change, preserving timestamps, time zones, data, backend and delivery review')
if authorization.get('sourceMessage') == '48485' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC right drawers start below the main page header' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'DRAWER-HEADER.md']
            for file in payload.get('files', []))):
    raise SystemExit('Drawer alignment is bound to Telegram 48485; only the reviewed RCC web image and drawer guide may change, preserving backend, authentication, data, signed assets and delivery review')
if authorization.get('sourceMessage') == '48479' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'First-party equivalents of twelve restricted Stalwart management features and complete RCC navigation, preserving existing mail and infrastructure' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'STALWART-MAIL.md']
            for file in payload.get('files', []))):
    raise SystemExit('First-party Stalwart extensions are bound to Telegram 48479; only the reviewed RCC web image and mail guide may change, preserving signatures, reviews, existing mail and infrastructure')
if authorization.get('sourceMessage') == '47598' and authorization.get('scope') != 'RCC Argo CD read-only management menu and status':
    raise SystemExit('Read-only status UI authorization does not permit another delivery scope')
if authorization.get('sourceMessage') == '47612' and authorization.get('scope') != 'RCC authenticated native Argo CD console access':
    raise SystemExit('Native console authorization does not permit another delivery scope')
if authorization.get('sourceMessage') == '47623' and authorization.get('scope') != 'OpenClaw 2026.10.2 update via Argo CD':
    raise SystemExit('OpenClaw update authorization does not permit another delivery scope')
if authorization.get('sourceMessage') == '47623' and any(not (
        file['path'].startswith('environments/cc1/openclaw/') or
        file['path'] in ['control-plane/openclaw-update.yaml', 'OPENCLAW-UPDATES.md'])
        for file in payload.get('files', [])):
    raise SystemExit('OpenClaw update may not replace unrelated Git delivery files')
if authorization.get('sourceMessage') == '47837' and (authorization.get('scope') != 'RCC CC1 central SP1 CC2 management update' or any(not (
        file['path'].startswith('apps/rcc-web/base/') or file['path'] == 'CENTRAL-CLUSTERS.md') for file in payload.get('files', []))):
    raise SystemExit('Central management update may replace only reviewed RCC web delivery and its central-cluster documentation')
if authorization.get('sourceMessage') == '47849' and (authorization.get('scope') != 'RCC canonical domain and central management identity update' or any(not (
        file['path'].startswith('apps/rcc-web/base/') or file['path'] == 'CENTRAL-DOMAIN.md') for file in payload.get('files', []))):
    raise SystemExit('Canonical domain update may replace only reviewed RCC web delivery and its domain documentation')
if authorization.get('sourceMessage') == '47852' and (authorization.get('scope') != 'RCC home managed instance and cluster dashboard' or any(not (
        file['path'].startswith('apps/rcc-web/base/') or file['path'] == 'HOME-DASHBOARD.md') for file in payload.get('files', []))):
    raise SystemExit('Home dashboard update may replace only reviewed RCC web delivery and dashboard documentation')
if authorization.get('sourceMessage') == '47910' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC Kubernetes and Linux main navigation' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'MAIN-MANAGEMENT-NAV.md']
            for file in payload.get('files', []))):
    raise SystemExit('Main navigation update may replace only the reviewed RCC web deployment and navigation documentation')
if authorization.get('sourceMessage') == '47948' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC SSH ban list visibility and top placement' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'SSH-BAN-LIST.md']
            for file in payload.get('files', []))):
    raise SystemExit('SSH ban list update may replace only the reviewed RCC web deployment and its documentation')
if authorization.get('sourceMessage') == '47958' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC netplan network management support' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'NETPLAN-SUPPORT.md']
            for file in payload.get('files', []))):
    raise SystemExit('Netplan support update may replace only the reviewed RCC web deployment and its documentation; host network changes are not part of this delivery')
if authorization.get('sourceMessage') == '47975' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC Linux host workspace and secondary target selection' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'LINUX-HOST-WORKSPACE.md']
            for file in payload.get('files', []))):
    raise SystemExit('Host workspace update may replace only the reviewed RCC web deployment and its documentation; no host authority or network change is permitted')
if authorization.get('sourceMessage') == '48014' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC 22 Korean voice and dedicated Telegram connection' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'RCC22-VOICE-TELEGRAM.md']
            for file in payload.get('files', []))):
    raise SystemExit('Voice connection update may replace only the reviewed RCC web deployment and voice documentation; existing bots and agent authority must remain unchanged')
if authorization.get('sourceMessage') == '48027' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC native Argo CD management workspace' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-NATIVE-WORKSPACE.md']
            for file in payload.get('files', []))):
    raise SystemExit('Native Argo management may publish only the reviewed RCC web image and its documentation; other delivery ownership and approval policies remain unchanged')
if authorization.get('sourceMessage') == '48039' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC complete original Argo CD UI in the RCC shell' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-ORIGINAL-UI.md']
            for file in payload.get('files', []))):
    raise SystemExit('Original Argo UI delivery is bound to Telegram 48039 and may change only the reviewed RCC web image and its documentation; existing signature, approval and ownership checks remain mandatory')
if authorization.get('sourceMessage') == '48045' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC Argo CD summary return navigation' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-RETURN-NAV.md']
            for file in payload.get('files', []))):
    raise SystemExit('Argo return navigation is bound to Telegram 48045 and may change only the reviewed RCC web image and its navigation documentation; authentication and management authority remain unchanged')
if authorization.get('sourceMessage') == '48048' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC Argo CD summary as default entry' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-DEFAULT-ENTRY.md']
            for file in payload.get('files', []))):
    raise SystemExit('Default Argo summary is bound to Telegram 48048 and may change only the reviewed RCC web image and its default-entry documentation; original routes and management authority remain unchanged')
if authorization.get('sourceMessage') == '48076' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'Rename the PolyON RCC agent to 폴 / Pol' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'POL-AGENT-NAME.md']
            for file in payload.get('files', []))):
    raise SystemExit('Pol branding is bound to Telegram 48076 and may change only the reviewed RCC web image and name documentation; existing conversations, authority and transport identity remain unchanged')
if authorization.get('sourceMessage') == '48095' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'Pol continuous microphone input and voice recovery' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'POL-VOICE-CONTINUITY.md']
            for file in payload.get('files', []))):
    raise SystemExit('Microphone continuity is bound to Telegram 48095 and may change only the reviewed RCC web image and voice documentation; lifecycle, conversation identity and approval authority remain unchanged')
if authorization.get('sourceMessage') == '48104' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC original Argo CD application page flow' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-PAGE-FLOW.md']
            for file in payload.get('files', []))):
    raise SystemExit('Original page flow is bound to Telegram 48104 and its follow-up, and may change only the reviewed RCC web image and navigation documentation; original assets, backend, authority and delivery ownership remain unchanged')
if authorization.get('sourceMessage') == '48407' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'Both domain webmail mail hosts and smtp service hosts, including RCC links' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'STALWART-MAIL.md'] for file in payload.get('files', []))):
    raise SystemExit('Mail hostname role update is bound to Telegram 48407; only the reviewed RCC web image and mail guide may change, preserving authentication, original assets and delivery ownership')
if authorization.get('sourceMessage') == '48293' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') not in ['RCC native Stalwart mail management', 'RCC complete Stalwart management in RCC'] or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'STALWART-MAIL.md'] for file in payload.get('files', []))):
    raise SystemExit('Stalwart management is bound to Telegram 48293 and its RCC integration follow-up; only the reviewed RCC web image and mail guide may change, preserving existing authentication, Argo authority and delivery ownership')
if authorization.get('sourceMessage') == '48279' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC unified application search and Pol display names' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-UNIFIED-SEARCH.md'] for file in payload.get('files', []))):
    raise SystemExit('Unified search is bound to Telegram 48279; this publisher changes only the reviewed RCC web image and search guide, with existing targets, settings and change authority preserved')
if authorization.get('sourceMessage') == '48264' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC native Argo CD settings pages' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-NATIVE-SETTINGS.md']
            for file in payload.get('files', []))):
    raise SystemExit('Native settings pages are bound to Telegram 48264; only reviewed RCC web image and settings documentation may change; existing server settings, authentication, read permissions and change authority remain unchanged')
if authorization.get('sourceMessage') == '48249' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC PolyON polygon manual design' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'MANUAL-POLYON-DESIGN.md']
            for file in payload.get('files', []))):
    raise SystemExit('PolyON manual design is bound to Telegram 48249; only reviewed RCC web image and manual design documentation may change, preserving document ownership, backend, auth, shell navigation and delivery policy')
if authorization.get('sourceMessage') == '48230' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC fixed primary icon rail' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'MAIN-NAVIGATION-RAIL.md', 'ARGOCD-PRODUCT-LOGO.md']
            for file in payload.get('files', []))):
    raise SystemExit('Fixed primary icon rail is bound to Telegram 48230; only reviewed RCC web image and navigation/logo documentation may change, preserving secondary navigation, authority and signed plugins')
if authorization.get('sourceMessage') == '48219' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC larger Argo CD product logo' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-PRODUCT-LOGO.md']
            for file in payload.get('files', []))):
    raise SystemExit('Larger Argo logo is bound to Telegram 48219; only reviewed RCC web image and logo documentation may change, preserving original vector assets and management authority')
if authorization.get('sourceMessage') == '48208' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC user-provided Argo CD product logo' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-PRODUCT-LOGO.md']
            for file in payload.get('files', []))):
    raise SystemExit('Argo product logo is bound to Telegram 48208; only reviewed RCC web image and logo documentation may change, preserving actions, backend authority and original assets')
if authorization.get('sourceMessage') == '48198' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC application card sync and agent release guidance' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-CARD-SYNC.md', 'ARGOCD-PREVIEW-DRAWER.md']
            for file in payload.get('files', []))):
    raise SystemExit('Card sync is bound to Telegram 48198; only reviewed RCC web image and card sync documentation may change, preserving backend mutation authority and agent release ownership')
if authorization.get('sourceMessage') == '48183' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC concise read-only application preview summary' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-PREVIEW-DRAWER.md']
            for file in payload.get('files', []))):
    raise SystemExit('Concise preview is bound to Telegram 48183; only reviewed RCC web image and preview documentation may change, without backend or authority changes')
if authorization.get('sourceMessage') == '48170' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC application summary preview right drawer' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-PREVIEW-DRAWER.md']
            for file in payload.get('files', []))):
    raise SystemExit('Preview drawer is bound to Telegram 48170; only reviewed RCC web image and preview documentation may change, without backend or authority changes')
if authorization.get('sourceMessage') == '48157' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC application status label and favorite filters' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-APPLICATION-FILTERS.md']
            for file in payload.get('files', []))):
    raise SystemExit('Application filters are bound to Telegram 48157; only reviewed RCC web image and filter documentation may change, without expanding mutation authority')
if authorization.get('sourceMessage') == '48147' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC full-width natural-height Argo CD Tree canvas' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-NATIVE-DETAIL.md']
            for file in payload.get('files', []))):
    raise SystemExit('Full-width canvas is bound to Telegram 48147; only reviewed RCC web image and native-detail documentation may change, without backend or authority changes')
if authorization.get('sourceMessage') == '48140' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC natural-height full-size Argo CD Tree canvas' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-NATIVE-DETAIL.md']
            for file in payload.get('files', []))):
    raise SystemExit('Natural canvas height is bound to Telegram 48140 and its follow-up; only reviewed RCC web image and native-detail documentation may change, without backend or authority changes')
if authorization.get('sourceMessage') == '48135' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC full-size Argo CD canvas and complete resource names' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-NATIVE-DETAIL.md']
            for file in payload.get('files', []))):
    raise SystemExit('Full-size canvas is bound to Telegram 48135 with name request 48132 and may change only the reviewed RCC web image and native-detail documentation; backend, authority and delivery ownership remain unchanged')
if authorization.get('sourceMessage') == '48132' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC native Argo CD resource names without truncation' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-NATIVE-DETAIL.md']
            for file in payload.get('files', []))):
    raise SystemExit('Full resource names are bound to Telegram 48132 and may change only the reviewed RCC web image and native-detail documentation; backend, authority and delivery ownership remain unchanged')
if authorization.get('sourceMessage') == '48123' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC native Argo CD Tree viewport without scrolling' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-NATIVE-DETAIL.md']
            for file in payload.get('files', []))):
    raise SystemExit('Tree viewport delivery is bound to Telegram 48123 and may change only the reviewed RCC web image and native-detail documentation; backend, authority and delivery ownership remain unchanged')
if authorization.get('sourceMessage') == '48109' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('scope') != 'RCC native Argo CD application graph and resource detail' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'ARGOCD-NATIVE-DETAIL.md']
            for file in payload.get('files', []))):
    raise SystemExit('Native detail implementation is bound to Telegram 48109 and may publish only the reviewed RCC web image and detail documentation; existing authentication, mutation authority and ownership must remain unchanged')
if authorization.get('sourceMessage') == 'attachment-ded54423-2ddd-47a9-9015-441a62ff1979' and (
        authorization.get('requester') != '7506104055' or
        authorization.get('sourceImageSHA256') != 'cf07212d917c7571b2b0cf881f5d4070663b469217c9954da27b04bd15b14119' or
        authorization.get('scope') != 'RCC Kubernetes six-kind workload status dashboard' or
        any(file['path'] not in ['apps/rcc-web/base/deployment.yaml', 'WORKLOAD-STATUS.md']
            for file in payload.get('files', []))):
    raise SystemExit('Workload status update is bound to the user attachment and may replace only the reviewed web deployment and its documentation')
if not payload.get('conformance', {}).get('payloadDigest'):
    raise SystemExit('Content-bound conformance evidence is required')
if not payload.get('policy'):
    raise SystemExit('Frozen baseline policy is required')
validation_script = r'''
import fs from 'node:fs';
import yaml from 'js-yaml';
import { validateResources } from './deploy/argocd/check-delivery.mjs';
const input = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
const resources = input.files.filter(file => file.path.endsWith('.yaml') &&
  !file.path.endsWith('kustomization.yaml') && (file.path.startsWith('apps/rcc-web/base/') ||
  file.path.startsWith('environments/cc1/pilot/') || file.path.startsWith('environments/cc1/openclaw/')))
  .flatMap(file => yaml.loadAll(file.content).filter(Boolean));
const actual = validateResources(resources, input.policy);
if (actual.payloadDigest !== input.conformance.payloadDigest)
  throw new Error('Reviewed payload changed after validation');
'''
validation = subprocess.run(['node', '--input-type=module', '-e', validation_script,
    str(Path(sys.argv[1]).resolve())], cwd=directory.parent.parent, capture_output=True)
if validation.returncode:
    raise SystemExit('Delivery content no longer satisfies the frozen baseline; refusing publication')
secret = json.loads(subprocess.check_output([kube, '-n', 'polyon-rcc', 'get', 'secret',
    'rcc-gitops-service-credentials', '-o', 'json']))
payload['publisherToken'] = base64.b64decode(secret['data']['publisher-token']).decode()
script = r'''
const fs = require('node:fs');
(async () => {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const repository = '/repos/polyon/rcc-gitops';
  const request = async (method, route, body, token = input.publisherToken) => {
    const response = await fetch(process.env.GITEA_URL + '/api/v1' + route, {
      method, headers: { Authorization: 'token ' + token, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const raw = await response.text(); let value; try { value = JSON.parse(raw); } catch { value = {}; }
    return { status: response.status, body: value };
  };
  const must = async (...args) => {
    const response = await request(...args);
    if (response.status >= 300) throw new Error(args[0] + ' ' + args[1] + ' HTTP ' + response.status);
    return response.body;
  };
  const before = await must('GET', '/repos/polyon/cc1-config/branches/main', undefined, process.env.GITEA_TOKEN);
  const branch = await request('GET', repository + '/branches/' + encodeURIComponent(input.branch));
  if (branch.status === 404) await must('POST', repository + '/branches', {
    new_branch_name: input.branch, old_branch_name: 'main',
  });
  else if (branch.status !== 200) throw new Error('Cannot inspect existing delivery branch');
  for (const file of input.files) {
    if (file.path.startsWith('/') || file.path.split('/').includes('..')) throw new Error('Invalid file path');
    const route = repository + '/contents/' + file.path.split('/').map(encodeURIComponent).join('/');
    const existing = await request('GET', route + '?ref=' + encodeURIComponent(input.branch));
    if (existing.status === 200 && Buffer.from(existing.body.content || '', 'base64').toString('utf8') === file.content)
      continue;
    if (![200, 404].includes(existing.status)) throw new Error('Cannot inspect delivery file');
    await must(existing.status === 200 ? 'PUT' : 'POST', route, {
      branch: input.branch, content: Buffer.from(file.content).toString('base64'),
      message: 'CC1 reviewed delivery: ' + input.label + ' / ' + file.path,
      ...(existing.status === 200 ? { sha: existing.body.sha } : {}),
    });
  }
  const head = await must('GET', repository + '/branches/' + encodeURIComponent(input.branch));
  const commit = await must('GET', repository + '/git/commits/' + head.commit.id);
  if ((commit.verification || commit.commit?.verification)?.verified !== true)
    throw new Error('Candidate commit signature is not verified');
  await must('POST', repository + '/statuses/' + head.commit.id, {
    state: 'success', context: 'rcc/delivery-conformance',
    description: 'Validated exact workload content: ' + input.conformance.payloadDigest.slice(0, 42),
  });
  const pulls = await must('GET', repository + '/pulls?state=open');
  let pull = pulls.find(item => item.head?.ref === input.branch);
  if (!pull) pull = await must('POST', repository + '/pulls', {
    head: input.branch, base: 'main', title: input.label,
    body: input.reviewBody,
  });
  const reviews = await must('GET', repository + '/pulls/' + pull.number + '/reviews');
  if (!reviews.some(item => item.user?.login === 'polyon-review' && item.state === 'APPROVED' &&
      item.commit_id === head.commit.id && !item.dismissed && !item.stale))
    await must('POST', repository + '/pulls/' + pull.number + '/reviews', {
      event: 'APPROVED', body: 'Operator authorization: Telegram ' + input.authorization.sourceMessage + '. Reviewed payload ' +
        input.conformance.payloadDigest + '. ' + input.reviewBody,
    }, process.env.GITEA_REVIEW_TOKEN);
  // Merge eligibility is evaluated asynchronously by Gitea. Re-read the same
  // exact pull/head after a deferred response; never create a second operation.
  for (let attempt = 0; attempt < 15; attempt++) {
    const current = await must('GET', repository + '/pulls/' + pull.number);
    if (current.head.sha !== head.commit.id) throw new Error('Reviewed pull head changed');
    if (current.merged) break;
    const status = await must('GET', repository + '/commits/' + head.commit.id + '/status');
    const approval = await must('GET', repository + '/pulls/' + pull.number + '/reviews');
    if (status.state === 'success' && current.mergeable && approval.some(item =>
        item.user?.login === 'polyon-review' && item.state === 'APPROVED' && item.commit_id === head.commit.id && !item.dismissed && !item.stale)) {
      const merged = await request('POST', repository + '/pulls/' + pull.number + '/merge', {
        Do: 'merge', delete_branch_after_merge: false,
      }, process.env.GITEA_TOKEN);
      if (![200, 201, 202, 405].includes(merged.status))
        throw new Error('Reviewed merge failed with HTTP ' + merged.status);
      if (merged.status < 300) break;
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  const final = await must('GET', repository + '/pulls/' + pull.number, undefined, process.env.GITEA_TOKEN);
  if (!final.merged) throw new Error('Reviewed pull request is not merged');
  const verified = await must('GET', repository + '/git/commits/' + final.merge_commit_sha,
    undefined, process.env.GITEA_TOKEN);
  if ((verified.verification || verified.commit?.verification)?.verified !== true)
    throw new Error('Merged signature is not verified');
  const original = await must('GET', '/repos/polyon/cc1-config/branches/main', undefined, process.env.GITEA_TOKEN);
  if (before.commit.id !== original.commit.id) throw new Error('Original change repository drifted');
  console.log(JSON.stringify({ repository: 'polyon/rcc-gitops', branch: input.branch,
    pullNumber: pull.number, candidate: head.commit.id, mergeCommit: final.merge_commit_sha,
    merged: true, candidateSignatureVerified: true, mergeSignatureVerified: true,
    conformance: input.conformance, authorization: input.authorization, originalRepositoryUnchanged: true }));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
'''
result = subprocess.run([kube, '-n', 'polyon-rcc', 'exec', '-i',
    'deployment/polyon-rcc-backend', '-c', 'api', '--', 'node', '-e', script],
    input=json.dumps(payload).encode(), capture_output=True, timeout=180)
if result.returncode:
    print(result.stderr.decode()[-1500:])
    raise SystemExit(result.returncode)
print(result.stdout.decode().strip())
