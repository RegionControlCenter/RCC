import test from 'node:test';
import assert from 'node:assert/strict';
import { validateResources } from './check-delivery.mjs';
const oldImage='ghcr.io/openclaw/openclaw@sha256:'+'a'.repeat(64),image='ghcr.io/openclaw/openclaw@sha256:'+'b'.repeat(64);
const base={kind:'Deployment',metadata:{name:'rcc-system-agent',namespace:'polyon-rcc-agent',labels:{managed:'rcc'}},spec:{replicas:1,template:{spec:{containers:[{name:'gateway',image:oldImage,env:[{name:'RCC_LLM_API_KEY',valueFrom:{secretKeyRef:{name:'original',key:'api-key'}}}]}],volumes:[{name:'home',persistentVolumeClaim:{claimName:'original-home'}}]}}}};
const policy={baseline:{items:[base]},allowedImages:[oldImage,image],openclaw:{authorization:'47623',names:['rcc-system-agent'],image}};
const candidate=()=>{const d=structuredClone(base);d.metadata.annotations={'rcc.polyon.io/engine-image-owner':'argocd'};d.spec.template.spec.containers[0].image=image;return d;};
test('explicit OpenClaw upgrade admits only the reviewed image on the existing runtime',()=>{assert.equal(validateResources([candidate()],policy).resources,1)});
for (const [name,change] of Object.entries({replica:d=>d.spec.replicas=0,volume:d=>d.spec.template.spec.volumes[0].persistentVolumeClaim.claimName='other',secret:d=>d.spec.template.spec.containers[0].env[0].valueFrom.secretKeyRef.name='other',identity:d=>d.metadata.name='other-gateway',privilege:d=>d.spec.template.spec.hostNetwork=true,mutableImage:d=>d.spec.template.spec.containers[0].image='ghcr.io/openclaw/openclaw:latest'}))
 test('OpenClaw upgrade refuses '+name+' drift',()=>{const d=candidate();change(d);assert.throws(()=>validateResources([d],policy));});
test('web delivery authority cannot silently update an OpenClaw gateway',()=>{const p=structuredClone(policy);delete p.openclaw;assert.throws(()=>validateResources([candidate()],p));});
