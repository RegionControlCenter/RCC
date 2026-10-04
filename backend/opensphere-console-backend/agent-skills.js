'use strict';
/**
 * RCC ops skills pack loader.
 *
 * Skills are versioned in the repository (backend/agent-skills/<name>/SKILL.md),
 * copied into the backend image, published by the backend as one ConfigMap in
 * the agent namespace and mounted read-only into every gateway
 * (versioned artifact + rollout digest). The enabled skills' bodies are
 * inlined into the gateway AGENTS.md (bootstrap context): OpenClaw's own skill
 * loader needs the fs `read` tool, which stays denied.
 */
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const SKILLS_CONFIGMAP = 'polyon-agent-skills';
const SKILLS_MOUNT = '/rcc-skills';
const MAX_SKILL_BYTES = 64 * 1024;

function skillsDir(env = process.env) {
  const candidates = [env.AGENT_SKILLS_DIR, path.join(__dirname, 'agent-skills'), path.join(__dirname, '..', 'agent-skills')].filter(Boolean);
  return candidates.find((dir) => fs.existsSync(dir)) || null;
}

function parseFrontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return {};
  const out = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

/** Returns { skills: [{name, description, version, content, digest}], digest }. */
function loadSkillPack(dir = skillsDir()) {
  if (!dir) return { skills: [], digest: 'none' };
  const skills = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const file = path.join(dir, entry.name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file, 'utf8');
    if (Buffer.byteLength(content) > MAX_SKILL_BYTES) throw new Error(`skill ${entry.name} exceeds ${MAX_SKILL_BYTES} bytes`);
    const meta = parseFrontmatter(content);
    const name = meta.name || entry.name;
    if (!SKILL_NAME_RE.test(name) || name !== entry.name) throw new Error(`skill directory ${entry.name} must match its frontmatter name`);
    skills.push({
      name,
      description: String(meta.description || '').slice(0, 300),
      version: String(meta.version || '0.0.0'),
      content,
      digest: createHash('sha256').update(content).digest('hex').slice(0, 16),
    });
  }
  const digest = createHash('sha256').update(skills.map((s) => `${s.name}@${s.digest}`).join(',')).digest('hex').slice(0, 16);
  return { skills, digest };
}

/** ConfigMap body for the pack (keys <name>.md, mounted as <name>/SKILL.md). */
function skillsConfigMap(namespace, pack, labels = {}) {
  return {
    apiVersion: 'v1', kind: 'ConfigMap',
    metadata: { name: SKILLS_CONFIGMAP, namespace, labels: { ...labels, 'app.kubernetes.io/component': 'agent-skills' }, annotations: { 'rcc.polyon.io/skills-digest': pack.digest } },
    data: Object.fromEntries(pack.skills.map((s) => [`${s.name}.md`, s.content])),
  };
}

module.exports = { loadSkillPack, skillsConfigMap, skillsDir, parseFrontmatter, SKILLS_CONFIGMAP, SKILLS_MOUNT, SKILL_NAME_RE };
