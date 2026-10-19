import {afterEach,describe,it,expect,vi} from 'vitest';
import {rccFeature,rccFeatureFromPath} from './rccFeatures';
const destinations:Record<string,string>={'CustomComponent/Dashboard':'dashboard','x:Tenant':'tenants','x:Trace/InboundDelivery':'inbound','x:Trace/OutboundDelivery':'outbound','CustomComponent/LiveTracing':'live','x:TracingStore':'tracing-store','x:MetricsStore':'metrics-store','x:SpamLlm':'classifier','x:Alert':'alerts','x:AiModel':'models','x:MaskedEmail':'masked','x:ArchivedItem':'archive'};
afterEach(()=>vi.unstubAllEnvs());
describe('first-party RCC feature navigation',()=>{
 for(const[view,feature]of Object.entries(destinations))it(view+' uses its separately authorized first-party destination',()=>{vi.stubEnv('VITE_RCC_EMBED','true');expect(rccFeature(view)).toBe(feature);expect(rccFeatureFromPath('/Management/'+view)).toBe(feature);});
 it('standalone upstream behavior is unchanged',()=>{vi.stubEnv('VITE_RCC_EMBED','false');for(const view of Object.keys(destinations)){expect(rccFeature(view)).toBeNull();expect(rccFeatureFromPath('/Management/'+view)).toBeNull();}});
 it('deep ids and encoded native object names still use first-party destinations',()=>{vi.stubEnv('VITE_RCC_EMBED','true');expect(rccFeatureFromPath('/Account/x%3AArchivedItem/owned')).toBe('archive');expect(rccFeatureFromPath('/Settings/x:AiModel/owned')).toBe('models');});
 it('ordinary native settings and malformed paths are not treated as licensed replacements',()=>{vi.stubEnv('VITE_RCC_EMBED','true');expect(rccFeature('x:Domain')).toBeNull();expect(rccFeatureFromPath('/Settings/x:SystemSettings')).toBeNull();expect(rccFeatureFromPath('/Settings/%E0%A4')).toBeNull();expect(rccFeatureFromPath('//foreign.invalid/x:Tenant')).toBeNull();});
});
