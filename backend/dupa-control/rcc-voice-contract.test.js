'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('RCC microphone is same-origin opt-in; all other denied device policies stay denied',()=>{
 const conf=read('nginx/rcc.conf.template');const policies=conf.split('\n').filter(l=>l.includes('Permissions-Policy'));
 assert.equal(policies.length,7);for(const p of policies){assert.match(p,/camera=\(\), microphone=\(self\), geolocation=\(\), payment=\(\), usb=\(\)/);assert.doesNotMatch(p,/microphone=\*|microphone=\([^s]/);}
 const service=read('src/app/core/agent-voice.service.ts');assert.match(service,/document.hidden/);assert.match(service,/ko-KR/);assert.doesNotMatch(service,/getUserMedia|MediaRecorder|localStorage/);
 const composer=read('src/app/os/os-agent-composer.ts');assert.match(composer,/startDictation\(\)/);assert.match(composer,/ngOnDestroy\(\).*voice.stop/);
});
test('transport is separate from locked native OpenClaw channels and uses canonical current AAL1 operator authority',()=>{
 const api=read('backend/opensphere-console-backend/agent-api.js'),tg=read('backend/opensphere-console-backend/agent-telegram.js');
 assert.match(api,/freshChatActor\(context.req,context.turn\)/);assert.match(tg,/assurance:'aal1'/);assert.match(tg,/resolveActor\(binding.user_id/);assert.match(tg,/reservedBotIds.includes/);
 assert.doesNotMatch(tg,/deleteWebhook|setWebhook|x-openclaw-scopes|SUPABASE_JWT_SECRET|mint.*Token/);
});
test('voice controls use independently selected icons from the requested Carbon catalog',()=>{
 const proof=JSON.parse(read('docs/agent-voice-carbon-icons.json'));assert.equal(proof.catalog,'https://icons.opl.io.kr/?source=carbon');assert.equal(Object.keys(proof.icons).length,6);
 for(const [name,icon]of Object.entries(proof.icons)){assert.match(icon.sourceUrl,new RegExp('/'+proof.upstreamCommit+'/icons/carbon/'+name+'\\.svg$'));assert.match(icon.sha256,/^[a-f0-9]{64}$/);}
 assert.match(read('src/app/os/os-agent-composer.ts'),/icons.microphone/);assert.match(read('src/app/os/os-agent-composer.ts'),/icons\['chat-bot'\]/);
});
