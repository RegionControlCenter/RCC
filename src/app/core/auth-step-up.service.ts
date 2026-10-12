import { Injectable, effect, inject, signal } from '@angular/core';
import { AuthService } from './auth.service';
import { AgentApiError } from './agent.service';

export class StepUpCancelled extends Error { constructor() { super('추가 인증을 취소했습니다. 요청한 작업은 수행하지 않았습니다.'); } }
type Pending = { subject: string; owner: object; resolve: () => void; reject: (error: Error) => void };
@Injectable({ providedIn: 'root' })
export class AuthStepUpService {
  readonly auth = inject(AuthService);
  readonly open = signal(false);
  readonly busy = signal(false);
  readonly state = signal<'idle' | 'loading' | 'ready' | 'missing' | 'error'>('idle');
  readonly label = signal('현재 세션 인증');
  readonly error = signal('');
  code = '';
  private pending: Pending | null = null;
  constructor() { effect(() => { if (this.open() && this.pending && this.auth.subject() !== this.pending.subject) this.cancel(); }); }
  request(label: string, owner: object, force = false): Promise<void> {
    if (!force && this.auth.assurance() === 'aal2') return Promise.resolve();
    if (!this.auth.subject() || this.pending) return Promise.reject(new StepUpCancelled());
    return new Promise((resolve, reject) => {
      this.pending = { subject: this.auth.subject(), owner, resolve, reject };
      this.label.set(label); this.code = ''; this.error.set(''); this.open.set(true);
      void this.loadFactor();
    });
  }
  cancel(owner?: object): void {
    if (owner && this.pending?.owner !== owner) return;
    const p = this.pending; this.pending = null; this.open.set(false); this.busy.set(false); this.code = ''; this.error.set(''); this.state.set('idle');
    p?.reject(new StepUpCancelled());
  }
  validCode(): boolean { return /^\d{6}$/.test(this.code); }
  async loadFactor(): Promise<void> {
    const p = this.pending; if (!p) return;
    this.state.set('loading');
    try { const ready = await this.auth.hasVerifiedTotp(); if (p === this.pending) this.state.set(ready ? 'ready' : 'missing'); }
    catch { if (p === this.pending) this.state.set('error'); }
  }
  async verify(): Promise<void> {
    const p = this.pending;
    if (!p || this.busy() || this.state() !== 'ready' || !this.validCode()) return;
    const code = this.code; this.code = ''; this.busy.set(true); this.error.set('');
    try {
      await this.auth.stepUpWithTotp(code);
      if (p !== this.pending) return;
      if (p.subject !== this.auth.subject() || this.auth.assurance() !== 'aal2') { this.cancel(); return; }
      this.pending = null; this.open.set(false); this.state.set('idle'); p.resolve();
    } catch { if (p === this.pending) this.error.set('추가 인증을 완료하지 못했습니다. 인증 앱의 현재 코드를 확인해 다시 입력하십시오.'); }
    finally { if (!this.pending || p === this.pending) this.busy.set(false); }
  }
  async withStepUp<T>(action: () => Promise<T>, label: string, owner: object, valid: () => boolean = () => true): Promise<T> {
    const subject = this.auth.subject();
    try { return await action(); }
    catch (error) {
      if (!(error instanceof AgentApiError) || error.status !== 403 || !(error.reason === 'mfa-required' || !error.reason && error.message === 'this agent administration action requires MFA assurance aal2')) throw error;
      if (!subject || this.auth.subject() !== subject || !valid()) throw new StepUpCancelled();
      await this.request(label, owner, true);
      if (this.auth.subject() !== subject || this.auth.assurance() !== 'aal2' || !valid()) throw new StepUpCancelled();
      return action(); // Only a proven pre-write authentication denial permits one retry.
    }
  }
}
