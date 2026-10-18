#!/usr/bin/env node
// Keep the complete version-matched upstream program; integration patches only
// concern RCC authentication, navigation, streaming and the owner-provided logo.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const vendor=path.join(root,'vendor/stalwart-webui');
const output=path.join(root,'public/stalwart-console');
const env={...process.env,VITE_RCC_EMBED:'true',VITE_API_BASE_URL:'/api/platform/mail-console',VITE_ACCESS_TOKEN:'',VITE_DEBUG_JMAP:'',VITE_DEBUG_FORMS:''};
execFileSync(process.execPath,[path.join(vendor,'node_modules/typescript/bin/tsc'),'-b'],{cwd:vendor,env,stdio:'inherit'});
execFileSync(process.execPath,[path.join(vendor,'node_modules/vite/bin/vite.js'),'build'],{cwd:vendor,env,stdio:'inherit'});
// This is this build's generated directory, not user content. Prevent old
// hashed bundles from accumulating across local rebuilds.
if(fs.existsSync(output)){
  const marker=path.join(output,'integration.json');
  if(!fs.existsSync(marker)||JSON.parse(fs.readFileSync(marker,'utf8')).completeUpstreamUi!==true)throw Error('Refusing to replace an unrecognized output directory');
  fs.rmSync(output,{recursive:true});
}
fs.mkdirSync(output,{recursive:true});
fs.cpSync(path.join(vendor,'dist'),output,{recursive:true});
// Corresponding upstream and modified client source; no deployment secrets,
// node_modules, compiled output or private RCC repository files are published.
execFileSync('/usr/bin/tar',['-czf',path.join(output,'source.tar.gz'),'--exclude=node_modules','--exclude=dist','--exclude=.git','--exclude=.env.local','--exclude=.env.production.local','-C',path.dirname(vendor),path.basename(vendor)],{stdio:'inherit'});
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const files=[];
function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,entry.name);if(entry.isDirectory())walk(p);else if(entry.isFile())files.push({path:path.relative(output,p),sha256:sha(p)});}}
walk(output);
const metadata={upstream:'https://github.com/stalwartlabs/webui',version:'1.0.11',serverVersion:'0.16.26',completeUpstreamUi:true,source:'source.tar.gz',authentication:'existing RCC administrator session; server-side Stalwart credential',sourceSha256:sha(path.join(output,'source.tar.gz')),files};
fs.writeFileSync(path.join(output,'integration.json'),JSON.stringify(metadata,null,2)+'\n');
console.log('Complete Stalwart WebUI built:',files.length,'files; corresponding source included.');
