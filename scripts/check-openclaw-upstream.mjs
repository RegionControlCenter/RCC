#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { loadPin, createPublicClient, discoverCandidate, completeChangeAnalysis, atomicJson } from './lib/openclaw-upstream.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { out: { type: 'string' }, version: { type: 'string' }, 'complete-diff': { type: 'boolean' } } });
const out = path.resolve(values.out || path.join(root, '.artifacts/openclaw-upstream'));
try {
  const report = await discoverCandidate(await loadPin(root), createPublicClient(), { version: values.version });
  if (values['complete-diff']) await completeChangeAnalysis(report, path.join(out, 'source-cache.git'));
  await mkdir(out, { recursive: true });
  await atomicJson(path.join(out, 'candidate.json'), report);
  const lines = ['# 폴 (Pol) OpenClaw 업스트림 검토', '', `- 확인: ${report.checkedAt}`, `- 운영 승인 버전: ${report.approved.version}`, `- 후보: [${report.candidate.version}](${report.candidate.releaseUrl})`, `- 대상: ${report.candidate.platform}`, `- 상태: ${report.state}`, '- 운영 버전·설정·키·세션은 변경하지 않음', `- 변경 분석: ${report.analysis.categories.join(', ') || '동일 릴리스'}`, `- 변경 파일: ${report.analysis.files.length}${report.analysis.fileListMayBeTruncated ? ' (GitHub 목록 상한에 도달; 전체 변경 검토 필요)' : ''}`, '', '## 운영 반영 전 확인', '', ...Object.entries(report.promotionGates).map(([k, v]) => `- ${k}: ${v}`), '', '## 업스트림 릴리스 노트 (참고 자료)', '', report.candidate.notes];
  await writeFile(path.join(out, 'review.md'), `${lines.join('\n')}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ state: report.state, approved: report.approved.version, candidate: report.candidate.version, report: out, productionChanged: false }));
} catch (error) {
  await atomicJson(path.join(out, 'last-error.json'), { at: new Date().toISOString(), error: error.message, state: 'check-failed', productionChanged: false });
  console.error(error.message); process.exitCode = 1;
}
