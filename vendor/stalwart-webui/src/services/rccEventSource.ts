/* SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL
 * Keep all original metrics/tracing/delivery streams, adding RCC authorization
 * in headers. Neither the RCC token nor the upstream stream token enters URLs.
 */
import { useAuthStore } from '@/stores/authStore';
import { RCC_EMBED } from './rccBridge';

class RccEventSource extends EventTarget {
  readonly CONNECTING = 0; readonly OPEN = 1; readonly CLOSED = 2;
  readonly withCredentials = false;
  readonly url: string;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  private controller = new AbortController();
  private stopped = false;
  constructor(value: string) {
    super();
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/platform/mail-console/api/live/')) throw Error('Unsupported stream origin');
    const streamToken = url.searchParams.get('token') || ''; url.searchParams.delete('token');
    this.url = url.toString(); void this.start(streamToken);
  }
  private emit(type: string, data?: string) {
    const event = data === undefined ? new Event(type) : new MessageEvent(type, { data });
    this.dispatchEvent(event);
    if (type === 'open') this.onopen?.(event);
    if (type === 'error') this.onerror?.(event);
    if (type === 'message') this.onmessage?.(event as MessageEvent);
  }
  private async start(streamToken: string) {
    try {
      const access = useAuthStore.getState().accessToken;
      if (!access) throw Error('RCC connection expired');
      const response = await fetch(this.url, { headers: { Authorization: 'Bearer ' + access, 'X-Stalwart-Stream-Token': streamToken, 'X-OS-Idempotency-Key': crypto.randomUUID() }, redirect: 'error', signal: this.controller.signal });
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) throw Error('Stream connection was not accepted');
      this.readyState = this.OPEN; this.emit('open');
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = '', eventType = 'message', data: string[] = [];
      while (!this.stopped) {
        const chunk = await reader.read(); if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        if (buffer.length > 8 * 1024 * 1024) throw Error('Stream event exceeds the supported size');
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).replace(/\r$/, ''); buffer = buffer.slice(newline + 1);
          if (!line) { if (data.length) this.emit(eventType, data.join('\n')); eventType = 'message'; data = []; }
          else if (line.startsWith('event:')) eventType = line.slice(6).trimStart();
          else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        }
      }
      if (!this.stopped) throw Error('Stream ended');
    } catch { if (!this.stopped) { this.readyState = this.CLOSED; this.emit('error'); } }
  }
  close() { this.stopped = true; this.readyState = this.CLOSED; this.controller.abort(); }
}
export function createEventSource(url: string): EventSource {
  return RCC_EMBED ? new RccEventSource(url) as unknown as EventSource : new EventSource(url);
}
