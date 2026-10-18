/* SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL */
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
vi.mock('@/stores/authStore',()=>({useAuthStore:{getState:()=>({accessToken:'isolated-rcc-token'})}}));
vi.mock('./rccBridge',()=>({RCC_EMBED:true}));
import {createEventSource} from './rccEventSource';
describe('RCC authenticated original event streams',()=>{
 beforeEach(()=>vi.stubGlobal('window',{location:{origin:'https://rcc.example.invalid'}}));
 afterEach(()=>vi.unstubAllGlobals());
 it('moves tokens out of URLs and parses chunked original named multiline events',async()=>{
  let controller!:ReadableStreamDefaultController<Uint8Array>;
  const fetcher=vi.fn(async()=>new Response(new ReadableStream<Uint8Array>({start(c){controller=c;}}),{headers:{'Content-Type':'text/event-stream'}}));
  vi.stubGlobal('fetch',fetcher);
  const stream=createEventSource('https://rcc.example.invalid/api/platform/mail-console/api/live/tracing?token=isolated-stream-token&filter=test');
  const events:string[]=[];stream.addEventListener('trace',(e:Event)=>{events.push((e as MessageEvent).data);});
  await vi.waitFor(()=>expect(stream.readyState).toBe(1));
  const [url,init]=fetcher.mock.calls[0] as unknown as [string,RequestInit];
  expect(url).toBe('https://rcc.example.invalid/api/platform/mail-console/api/live/tracing?filter=test');
  expect((init.headers as Record<string,string>).Authorization).toBe('Bearer isolated-rcc-token');
  expect((init.headers as Record<string,string>)['X-Stalwart-Stream-Token']).toBe('isolated-stream-token');
  const encode=new TextEncoder();controller.enqueue(encode.encode('event: tr'));controller.enqueue(encode.encode('ace\r\ndata: first\r\ndata: second\r\n\r\n'));
  await vi.waitFor(()=>expect(events).toEqual(['first\nsecond']));stream.close();expect(init.signal?.aborted).toBe(true);
 });
 it('closing an unestablished stream aborts fetch without emitting a reconnect error',async()=>{
  let signal:AbortSignal|undefined;
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{signal=init.signal as AbortSignal;return await new Promise<Response>((_resolve,reject)=>signal!.addEventListener('abort',()=>reject(new DOMException('closed','AbortError'))));}));
  const stream=createEventSource('https://rcc.example.invalid/api/platform/mail-console/api/live/metrics?token=isolated-stream-token');const error=vi.fn();stream.addEventListener('error',error);stream.close();await Promise.resolve();expect(signal?.aborted).toBe(true);expect(error).not.toHaveBeenCalled();expect(stream.readyState).toBe(2);
 });
});
