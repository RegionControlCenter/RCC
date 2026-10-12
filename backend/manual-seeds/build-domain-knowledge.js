'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const root=path.resolve(__dirname,'../..');
const names=['polyon-cc1-operating-context','polyon-pod-diagnosis','polyon-deployment-verification'];
const documents=names.map(name=>{const sourcePath=`docs/knowledge/${name}.md`,content=fs.readFileSync(path.join(root,sourcePath),'utf8');return {sourceId:`polyon-cc1/${name}`,sourcePath,title:content.split('\n')[0].replace(/^# /,''),content,version:'2026-10-11',updatedAt:'2026-10-11T00:00:00Z',status:'active',documentType:'runbook',authorityTier:1,language:'ko',environment:'cc1',product:'PolyON',visibility:'console-authenticated',checksum:'sha256:'+createHash('sha256').update(content).digest('hex')};});
fs.writeFileSync(path.join(__dirname,'polyon-domain-knowledge.json'),JSON.stringify({schema:'polyon.domain-knowledge/v1',version:'2026-10-11',source:{id:'polyon-cc1-operations',type:'repository',name:'PolyON CC1 운영 절차'},documents},null,2)+'\n');
