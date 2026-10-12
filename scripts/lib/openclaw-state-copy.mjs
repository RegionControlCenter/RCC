// Explicit operator-requested test of a verified backup copy. No live PVC or
// provider credentials are mounted; the existing probe's network isolation and
// synthetic model configuration remain in force.
import { spawn } from 'node:child_process';
import { writeFile, chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';

export function probeResultState(checks, backupCopy = false) {
  const names = ['target-platform-image', 'engine-version', 'generated-r2d2-config', 'config-schema', 'required-methods-and-scopes',
    'isolated-gateway-start', 'rcc-signed-websocket-protocol', 'different-user-rejected', 'primary-model-and-mcp', 'coding-model-key-and-no-tools'];
  if (backupCopy) names.push('verified-backup-restored', 'original-sessions-and-transcripts-retained');
  return checks.length === names.length && names.every((name) => checks.filter((c) => c.check === name && c.ok === true).length === 1)
    ? 'technical-probe-passed' : 'blocked';
}

export const stateFactsScript = `
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const stringify=v=>JSON.stringify(v,(_,x)=>typeof x==='bigint'?String(x):x);
const quote=v=>'"'+v.replaceAll('"','""')+'"';
const root=process.env.R2D2_STATE_COPY_ROOT||'/home/node/.openclaw';
const files=[];function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())walk(p);else if(e.isFile()&&e.name.endsWith('.sqlite'))files.push(p);}}
walk(root);const facts=[];
for(const file of files){const db=new DatabaseSync(file,{readOnly:true});try{const check=db.prepare('PRAGMA quick_check').all();if(!check.every(x=>Object.values(x)[0]==='ok'))throw Error('SQLite integrity failed');
const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(x=>x.name);const selected=[];
for(const table of tables){const count=db.prepare('SELECT COUNT(*) AS n FROM '+quote(table)).get().n;const item={name:table,count};
if(/session|transcript|message/.test(table)&&!/fts|receipt|lease|cache|watch|snapshot|alias/.test(table)){
const rows=db.prepare('SELECT * FROM '+quote(table));rows.setReadBigInts(true);const cols=db.prepare('PRAGMA table_info('+quote(table)+')').all();const pk=cols.filter(c=>c.pk).map(c=>c.name);const hashes=[];const ids=[];
const hashPayload=table==='transcript_events'||/(?:transcript.*(?:entries|payload)|session_entries|session_messages|agent_entries)$/.test(table);
for(const row of rows.iterate()){if(pk.length)ids.push(stringify(pk.map(k=>row[k])));if(hashPayload)hashes.push(crypto.createHash('sha256').update(stringify(row)).digest('hex'));}
item.hashPayload=hashPayload;
item.ids=ids;item.rowHashes=hashes;}selected.push(item);}
facts.push({file:file.slice(root.length+1),pragmaVersion:db.prepare('PRAGMA user_version').get(),integrity:'ok',tables:selected});
}finally{db.close();}}
console.log(stringify({payloadHashVersion:1,databases:facts}));`;

export function compareStateCopyFacts(before, after) {
  const missing = [];
  if (before.payloadHashVersion !== 1 || after.payloadHashVersion !== 1) missing.push('evidence:payload-hashes-required');
  for (const database of before.databases) {
    const next = after.databases.find((x) => x.file === database.file);
    if (!next) { missing.push(`database:${database.file}`); continue; }
    for (const table of database.tables.filter((t) => t.ids || t.rowHashes)) {
      const current = next.tables.find((x) => x.name === table.name);
      if (!current) { missing.push(`table:${table.name}`); continue; }
      if (table.hashPayload && table.rowHashes.length !== table.count) missing.push(`${table.name}:incomplete-payload-evidence`);
      for (const field of ['ids', 'rowHashes']) {
        const values = new Set(current[field] || []);
        if ((table[field] || []).some((value) => !values.has(value))) missing.push(`${table.name}:${field}`);
      }
    }
  }
  return { ok: missing.length === 0, originalDatabases: before.databases.length, missing, integrity: 'ok' };
}

export async function restoreStateCopy({ remoteArchive, kubeWrapper, namespace, kube, out }) {
  await mkdir(out, { recursive: true, mode: 0o700 });
  await chmod(out, 0o700);
  if (!/^\/var\/lib\/r2d2-upgrades\/[a-zA-Z0-9._-]+\/(?:system|user)-before\.tar\.gz$/.test(remoteArchive)) throw new Error('Expected an operator-owned verified backup path');
  const writer = "const fs=require('node:fs');const out=fs.createWriteStream('/home/node/state-backup.tar.gz',{flags:'wx',mode:0o600});process.stdin.pipe(out);out.on('error',()=>process.exit(1));out.on('finish',()=>console.log(JSON.stringify({bytes:fs.statSync('/home/node/state-backup.tar.gz').size})));";
  const source = spawn('ssh', ['-o', 'BatchMode=yes', 'cc1-k3s', `sudo cat ${remoteArchive}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const target = spawn(kubeWrapper, ['-n', namespace, 'exec', '-i', 'probe', '-c', 'gateway', '--', 'node', '-e', writer], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', errors = '';
  source.stdout.pipe(target.stdin); target.stdin.on('error', () => {});
  target.stdout.on('data', (c) => { output += c; });
  for (const proc of [source, target]) proc.stderr.on('data', (c) => { errors = (errors + c).slice(-1500); });
  const finish = (p) => new Promise((resolve, reject) => { p.on('error', reject); p.on('close', resolve); });
  const codes = await Promise.all([finish(source), finish(target)]);
  if (codes.some((c) => c !== 0)) throw new Error(`Backup copy transfer failed (${codes.join(',')}): ${errors}`);
  await kube('-n', namespace, 'exec', 'probe', '-c', 'gateway', '--', 'node', '-e', "require('node:fs').mkdirSync('/home/node/.cache/state-copy-verify',{recursive:true,mode:0o700})");
  const restored = await kube('-n', namespace, 'exec', 'probe', '-c', 'gateway', '--', 'env', 'TMPDIR=/home/node/.cache/state-copy-verify', 'node', '/app/openclaw.mjs', 'backup', 'restore', '/home/node/state-backup.tar.gz', '--target', '/home/node/restored', '--json');
  await writeFile(path.join(out, 'backup-restore.json'), restored, { mode: 0o600 });
  const materialize = `const fs=require('node:fs'),path=require('node:path');const root='/home/node/restored';const dirs=fs.readdirSync(root).filter(x=>fs.statSync(path.join(root,x)).isDirectory());const sources=dirs.map(x=>path.join(root,x,'payload/posix/home/node/.openclaw')).filter(x=>fs.existsSync(x));if(sources.length!==1)throw Error('Ambiguous restored state root');fs.cpSync(sources[0],'/home/node/.openclaw',{recursive:true,force:true,preserveTimestamps:true});console.log(JSON.stringify({copied:true,archives:dirs.length}));`;
  await kube('-n', namespace, 'exec', 'probe', '-c', 'gateway', '--', 'node', '-e', materialize);
  const before = JSON.parse(await kube('-n', namespace, 'exec', 'probe', '-c', 'gateway', '--', 'node', '-e', stateFactsScript));
  await writeFile(path.join(out, 'state-before.json'), JSON.stringify(before, null, 2), { mode: 0o600 });
  // Re-apply only the probe's current synthetic RCC configuration. All source
  // session databases came from the verified archive, not a newly seeded state.
  await kube('-n', namespace, 'exec', 'probe', '-c', 'gateway', '--', 'node', '-e', "const fs=require('node:fs');const cfg=JSON.parse(fs.readFileSync('/fixture/openclaw.json','utf8'));cfg.gateway.publicOrigin='https://r2d2.fixture.invalid';fs.writeFileSync('/home/node/probe-config-batch.json',JSON.stringify(Object.entries(cfg).map(([path,value])=>({path,value}))));");
  await kube('-n', namespace, 'exec', 'probe', '-c', 'gateway', '--', 'env', 'TMPDIR=/home/node/.cache/state-copy-verify', 'node', '/app/openclaw.mjs', 'config', 'set', '--batch-file', '/home/node/probe-config-batch.json');
  return before;
}

export async function verifyStateCopy({ before, kube, namespace, out }) {
  const after = JSON.parse(await kube('-n', namespace, 'exec', 'probe', '-c', 'gateway', '--', 'node', '-e', stateFactsScript));
  await writeFile(path.join(out, 'state-after.json'), JSON.stringify(after, null, 2), { mode: 0o600 });
  await chmod(path.join(out, 'state-before.json'), 0o600);
  return compareStateCopyFacts(before, after);
}
