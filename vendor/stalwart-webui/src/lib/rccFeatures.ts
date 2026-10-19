/* PolyON-owned pages replace these menu destinations, not native edition checks. */
const FEATURES:Record<string,string>={
 'CustomComponent/Dashboard':'dashboard','x:Tenant':'tenants',
 'x:Trace/InboundDelivery':'inbound','x:Trace/OutboundDelivery':'outbound',
 'CustomComponent/LiveTracing':'live','x:TracingStore':'tracing-store',
 'x:MetricsStore':'metrics-store','x:SpamLlm':'classifier','x:Alert':'alerts',
 'x:AiModel':'models','x:MaskedEmail':'masked','x:ArchivedItem':'archive','x:Trace':'outbound'
};
export function rccFeature(view:string):string|null{return import.meta.env.VITE_RCC_EMBED==='true'?(FEATURES[view]||(view.startsWith('Dashboard/')?'dashboard':null)):null;}
export function rccFeatureFromPath(path:string):string|null{
 let value:string;try{value=decodeURIComponent(path.replace(/^\/stalwart-console/,''));}catch{return null;}
 for(const [view,feature] of Object.entries(FEATURES))if(new RegExp('^/[^/]+/'+view.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:/|$)').test(value))return import.meta.env.VITE_RCC_EMBED==='true'?feature:null;
 return /\/Dashboard\//.test(value)?rccFeature('Dashboard/'):null;
}
