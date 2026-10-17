export const ARGO_SETTING_SECTIONS = [
  {id:'repos',title:'저장소',description:'애플리케이션 소스와 저장소 연결 상태',paths:['repositories','repocreds'],symbol:'01'},
  {id:'certs',title:'인증서·알려진 호스트',description:'저장소 연결에 사용하는 인증서와 호스트 공개키',paths:['certificates'],symbol:'02'},
  {id:'gpgkeys',title:'GnuPG 공개키',description:'커밋 서명을 확인하는 공개키',paths:['gpgkeys'],symbol:'03'},
  {id:'clusters',title:'클러스터',description:'배포 대상과 연결 상태·관리 범위',paths:['clusters'],symbol:'04'},
  {id:'projects',title:'프로젝트',description:'허용 소스·대상·자원·역할·동기화 시간',paths:['projects'],symbol:'05'},
  {id:'accounts',title:'계정',description:'Argo CD 계정의 활성 상태와 기능',paths:['account'],symbol:'06'},
  {id:'appearance',title:'화면 테마',description:'원본 관리 화면과 공유하는 브라우저 테마',paths:[],symbol:'07'},
] as const;
export type ArgoSettingSection = typeof ARGO_SETTING_SECTIONS[number]['id'];
export interface SettingField {label:string;value:string}
export interface SettingGroup {title:string;fields:SettingField[]}
export interface SettingItem {id:string;name:string;subtitle:string;status:string;groups:SettingGroup[];project?:string}
export const record = (x:unknown):Record<string,unknown> => x!==null && typeof x==='object' && !Array.isArray(x) ? x as Record<string,unknown> : {};
const list=(x:unknown):unknown[]=>Array.isArray(x)?x:[];
const text=(x:unknown):string=>typeof x==='string'?x.replace(/(https?:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi,'$1[보호됨]@').replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/._=-]+/gi,'$1 [보호됨]').replace(/\b(password|passwd|token|secret|api[_-]?key|authorization)\s*[:=]\s*[^\s,;]+/gi,'$1=[보호됨]').replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,'[보호됨]'):typeof x==='number'?String(x):typeof x==='boolean'?(x?'예':'아니요'):'—';
const lines=(x:unknown)=>list(x).map(text).join('\n')||'등록 없음';
const field=(label:string,value:unknown):SettingField=>({label,value:text(value)});
const group=(title:string,fields:SettingField[]):SettingGroup=>({title,fields});
const state=(x:unknown)=>text(record(x)['status']);
const objects=(x:unknown,keys:string[])=>list(x).map(v=>keys.map(k=>text(record(v)[k])).join(' · ')).join('\n')||'등록 없음';
// Explicit display projection: never render arbitrary upstream JSON or credentials.
export function settingItems(section:ArgoSettingSection,body:unknown,credentialTemplates=false):SettingItem[] {
  return list(record(body)['items']).map(raw=>{
    const x=record(raw),m=record(x['metadata']),spec=record(x['spec']);
    if(section==='repos'){
      const url=text(x[credentialTemplates?'url':'repo']);const project=text(x['project']);
      return {id:(credentialTemplates?'template:':'repo:')+url+':'+(x['project']||''),name:text(x['name'])==='—'?url:text(x['name']),subtitle:url,status:credentialTemplates?'인증 템플릿':state(x['connectionState']),project:typeof x['project']==='string'?x['project']:undefined,groups:[group('저장소 연결',[field('주소',url),field('유형',x['type']),field('프로젝트',project),field('인증 템플릿',credentialTemplates),field('인증 상속',x['inheritedCreds']===true),field('연결 메시지',record(x['connectionState'])['message']),field('연결 확인',record(x['connectionState'])['attemptedAt'])]),group('연결 옵션',[field('인증서 검증 생략',x['insecure']===true),field('대용량 파일 지원',x['enableLfs']===true),field('컨테이너 레지스트리 지원',x['enableOCI']===true),field('자격 정보','서버에서 관리 · 비밀 값은 표시하지 않습니다.')])]};
    }
    if(section==='clusters')return{id:text(x['server'])!=='—'?text(x['server']):text(x['name']),name:text(x['name'])==='—'?text(x['server']):text(x['name']),subtitle:text(x['server']),status:state(x['connectionState']),project:typeof x['project']==='string'?x['project']:undefined,groups:[group('클러스터 연결',[field('이름',x['name']),field('서버',x['server']),field('프로젝트',x['project']),field('버전',x['serverVersion']||record(x['info'])['serverVersion']),field('연결 메시지',record(x['connectionState'])['message']),field('연결 확인',record(x['connectionState'])['attemptedAt'])]),group('관리 범위',[field('네임스페이스',lines(x['namespaces'])),field('클러스터 자원',x['clusterResources']),field('분할 번호',x['shard']),field('인증 구성','서버에서 관리 · 인증서·키·토큰은 표시하지 않습니다.')])]};
    if(section==='projects'){
      const name=text(m['name']);
      return {id:name,name,subtitle:text(spec['description']),status:'등록됨',project:name,groups:[group('프로젝트',[field('이름',name),field('설명',spec['description']),field('고유 식별자',m['uid']),field('구성 세대',m['generation'])]),group('허용 소스·대상',[field('소스 저장소',lines(spec['sourceRepos'])),field('소스 네임스페이스',lines(spec['sourceNamespaces'])),field('배포 대상',objects(spec['destinations'],['server','namespace','name']))]),group('자원 제한',[field('클러스터 자원 허용',objects(spec['clusterResourceWhitelist'],['group','kind'])),field('클러스터 자원 차단',objects(spec['clusterResourceBlacklist'],['group','kind'])),field('네임스페이스 자원 허용',objects(spec['namespaceResourceWhitelist'],['group','kind'])),field('네임스페이스 자원 차단',objects(spec['namespaceResourceBlacklist'],['group','kind']))]),...list(spec['roles']).map(r=>{const role=record(r);return group('역할 · '+text(role['name']),[field('설명',role['description']),field('그룹',lines(role['groups'])),field('정책',lines(role['policies']))])}),group('동기화 시간',[field('허용·차단 시간',list(spec['syncWindows']).map(w=>{const o=record(w);return [o['kind'],o['schedule'],o['duration'],o['timeZone'],'수동 허용: '+text(o['manualSync']),lines(o['applications']),lines(o['namespaces']),lines(o['clusters'])].filter(Boolean).join(' · ')}).join('\n')||'등록 없음')]),group('고아 자원',[field('경고',record(spec['orphanedResources'])['warn']),field('제외',objects(record(spec['orphanedResources'])['ignore'],['group','kind','name']))])]};
    }
    if(section==='accounts')return{id:text(x['name']),name:text(x['name']),subtitle:'Argo CD 서비스 계정',status:x['enabled']===true?'활성':x['enabled']===false?'비활성':'확인 안 됨',groups:[group('계정',[field('이름',x['name']),field('활성',x['enabled']),field('기능',lines(x['capabilities'])),field('계정 구분','Argo CD 내부 계정입니다. PolyON 로그인 사용자와 별개입니다.')])]};
    if(section==='certs')return{id:[x['serverName'],x['certType'],x['certSubType'],x['certInfo']].map(v=>typeof v==='string'?v:'').join('|'),name:text(x['serverName']),subtitle:[x['certType'],x['certSubType']].filter(Boolean).join(' · '),status:'등록됨',groups:[group('신뢰 정보',[field('호스트',x['serverName']),field('유형',x['certType']),field('알고리즘',x['certSubType']),field('인증서·키 정보',x['certInfo']),field('공개 인증 자료',x['certData'])])]};
    return{id:text(x['keyID']),name:text(x['keyID']),subtitle:text(x['owner']),status:'등록됨',groups:[group('공개키',[field('키 식별자',x['keyID']),field('지문',x['fingerprint']),field('소유자',x['owner']),field('유형',x['subType']),field('공개키 자료',x['keyData'])])]};
  });
}
export const ARGO_PREFERENCES_KEY='view_preferences';
export type ArgoTheme='auto'|'light'|'dark';
export function argoTheme(raw:string|null):ArgoTheme {try{const p=record(JSON.parse(raw||'{}'));return p['version']&&Number(p['version'])>=5&&['auto','light','dark'].includes(String(p['theme']))?p['theme'] as ArgoTheme:'auto';}catch{return'auto';}}
export function mergeArgoTheme(raw:string|null,theme:ArgoTheme):string {
  if(!['auto','light','dark'].includes(theme))throw Error('지원하지 않는 테마입니다.');
  const parsed=raw===null?{}:JSON.parse(raw);
  if(parsed===null||typeof parsed!=='object'||Array.isArray(parsed))throw Error('기존 화면 설정을 확인하지 못했습니다.');
  return JSON.stringify({...parsed,version:Math.max(5,Number.isFinite(Number(parsed.version))?Number(parsed.version):5),theme});
}
