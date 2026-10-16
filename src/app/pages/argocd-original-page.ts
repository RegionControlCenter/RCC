import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  OnDestroy,
  signal,
  untracked,
  ViewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { ClarityModule } from '@clr/angular';
import { HttpService } from '../core/http.service';
import { AuthService } from '../core/auth.service';
import { PerspectiveService } from '../core/perspective.service';
import { AuthStepUpService, StepUpCancelled } from '../core/auth-step-up.service';
import { AgentApiError } from '../core/agent.service';
import { argoLegacyDestination } from './argocd-original-routing';
import { CarbonIcon } from '../os/carbon-icon';
import { MANAGEMENT_CARBON_ICONS } from '../os/management-carbon-icons';

const SESSION = '/api/platform/argocd/console-session';
const INTENTS = '/api/platform/argocd/console-intents';
const ASSETS = '/argocd-assets/v3.5.5/';
interface NativeMount {
  mount(
    host: HTMLElement,
    callbacks: {
      expired: () => void;
      logout: () => void;
      beforeWrite: (
        method: string,
        path: string,
        payload: { body: unknown; snapshot?: { uid: string; generation: number } },
      ) => Promise<{ reason: string; idempotencyKey: string; intent: string }>;
    },
    signal?: AbortSignal,
  ): Promise<() => void>;
}
declare global {
  interface Window {
    RccArgoOriginal?: NativeMount;
  }
}
let scriptLoading: Promise<NativeMount> | null = null;
async function originalModule(): Promise<NativeMount> {
  if (window.RccArgoOriginal) return window.RccArgoOriginal;
  if (scriptLoading) return scriptLoading;
  scriptLoading = (async () => {
    const response = await fetch(ASSETS + 'manifest.json', {
      // Content integrity, not mtime/length validators, identifies this mutable
      // manifest. Reproducible images can keep the same ETag across releases.
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('원본 화면 배포 파일을 읽지 못했습니다.');
    const manifest = (await response.json()) as { version: string; entryIntegrity: string };
    if (
      manifest.version !== 'v3.5.5' ||
      !/^sha384-[A-Za-z0-9+/]{64}$/.test(manifest.entryIntegrity)
    )
      throw new Error('원본 화면의 고정 버전을 확인하지 못했습니다.');
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = ASSETS + 'rcc-argocd.js?v=' + encodeURIComponent(manifest.entryIntegrity);
      script.integrity = manifest.entryIntegrity;
      script.crossOrigin = 'anonymous';
      script.dataset['rccArgoOriginal'] = 'v3.5.5';
      script.onload = () => resolve();
      script.onerror = () => {
        script.remove();
        reject(new Error('원본 화면의 무결성 또는 로드를 확인하지 못했습니다.'));
      };
      document.head.appendChild(script);
    });
    if (!window.RccArgoOriginal?.mount) throw new Error('원본 화면 실행기가 준비되지 않았습니다.');
    return window.RccArgoOriginal;
  })();
  try {
    return await scriptLoading;
  } catch (error) {
    scriptLoading = null;
    throw error;
  }
}

@Component({
  selector: 'os-argocd-original-page',
  imports: [RouterLink, FormsModule, ClarityModule, CarbonIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="argo-view-navigation" aria-label="Argo CD 화면 전환">
      <a class="btn btn-outline btn-sm argo-summary-link" routerLink="/argocd/summary">
        <os-cicon [icon]="summaryIcon" [size]="16" />
        RCC 요약으로 돌아가기
      </a>
      <span class="argo-view-label">원본 전체 관리</span>
    </nav>
    @if (error()) {
      <section class="argo-connection-error" role="alert">
        <h1>Argo CD 연결 확인</h1>
        <p>{{ error() }}</p>
        <button type="button" class="btn btn-primary" (click)="connect()" [disabled]="busy()">
          다시 연결</button
        ><a routerLink="/argocd/summary">기존 배포 요약</a>
      </section>
    }
    @if (busy()) {
      <p class="argo-connecting" role="status">원본 관리 화면에 연결하고 있습니다.</p>
    }
    <div #nativeHost class="argo-original-host" aria-label="Argo CD 원본 관리 화면"></div>
    <clr-modal
      [clrModalOpen]="writeOpen()"
      (clrModalOpenChange)="!$event && cancelWrite()"
      [clrModalClosable]="!writeBusy()"
    >
      <h3 class="modal-title">관리 작업 확인</h3>
      <div class="modal-body">
        <p>원본 화면에서 요청한 다음 작업을 기존 권한과 추가 인증으로 확인합니다.</p>
        <code>{{ writeTarget() }}</code
        ><label for="argo-native-reason">작업 사유 · 8자 이상</label
        ><textarea
          id="argo-native-reason"
          class="clr-textarea"
          rows="3"
          maxlength="500"
          [(ngModel)]="reason"
          [disabled]="writeBusy()"
        ></textarea>
        @if (writeError()) {
          <p role="alert">{{ writeError() }}</p>
        }
      </div>
      <div class="modal-footer">
        <button
          class="btn btn-outline"
          type="button"
          (click)="cancelWrite()"
          [disabled]="writeBusy()"
        >
          취소</button
        ><button
          class="btn btn-primary"
          type="button"
          (click)="confirmWrite()"
          [disabled]="writeBusy() || !writePrepared() || reason.trim().length < 8"
        >
          추가 인증 후 계속
        </button>
      </div>
    </clr-modal>`,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: calc(100% + 3rem);
      min-height: 35rem;
      min-width: 0;
      margin: -1.5rem;
      position: relative;
    }
    .argo-original-host {
      flex: 1 1 0;
      min-height: 0;
      width: 100%;
      min-width: 0;
    }
    .argo-view-navigation {
      display: flex;
      flex: 0 0 auto;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 44px;
      padding: 6px 16px;
      border-bottom: 1px solid var(--clr-color-neutral-300, #d8d8d8);
      background: var(--clr-color-neutral-0, #fff);
    }
    .argo-summary-link {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin: 0;
      text-transform: none;
    }
    .argo-summary-link:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: 2px;
    }
    .argo-view-label {
      color: var(--clr-color-neutral-700, #575757);
      font-size: 12px;
      white-space: nowrap;
    }
    @media (max-width: 640px) {
      .argo-view-navigation {
        padding-inline: 8px;
      }
      .argo-view-label {
        display: none;
      }
    }
    .argo-connection-error {
      padding: 2rem;
    }
    .argo-connection-error a {
      margin-left: 1rem;
    }
    .argo-connecting {
      position: absolute;
      inset: 64px auto auto 16px;
      z-index: 1;
    }
    textarea {
      display: block;
      width: 100%;
      margin-top: 0.5rem;
    }
    label {
      display: block;
      margin-top: 1rem;
    }
    code {
      word-break: break-all;
      white-space: normal;
    }
  `,
})
export class ArgoCdOriginalPage implements AfterViewInit, OnDestroy {
  readonly summaryIcon = MANAGEMENT_CARBON_ICONS['dashboard'];
  private readonly http = inject(HttpService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly perspective = inject(PerspectiveService);
  private readonly stepUp = inject(AuthStepUpService);
  @ViewChild('nativeHost', { static: true }) private host!: ElementRef<HTMLDivElement>;
  readonly error = signal('');
  readonly busy = signal(false);
  readonly writeOpen = signal(false);
  readonly writeTarget = signal('');
  readonly writeError = signal('');
  readonly writeBusy = signal(false);
  readonly writePrepared = signal(false);
  reason = '';
  private ready = false;
  private disposed = false;
  private expiredOnce = false;
  private identity = '';
  private wasAllowed = false;
  private epoch = 0;
  private controller: AbortController | null = null;
  private disposeNative: (() => void) | null = null;
  private renewal: ReturnType<typeof setTimeout> | null = null;
  private pending: {
    subject: string;
    key: string;
    intent: string;
    resolve: (value: { reason: string; idempotencyKey: string; intent: string }) => void;
    reject: (error: Error) => void;
  } | null = null;
  private preparing: object | null = null;
  constructor() {
    effect(() => {
      const subject = this.auth.subject(),
        tokenValid = this.auth.hasValidToken(),
        authorizationReady = this.auth.authorizationReady(),
        valid = tokenValid && this.perspective.isAdmin();
      this.auth.tokenExp();
      untracked(() => {
        if (this.identity === subject && tokenValid && !authorizationReady) return;
        if (this.identity !== subject || this.wasAllowed !== valid) {
          this.identity = subject;
          this.wasAllowed = valid;
          this.clear();
          if (valid && this.ready) void this.connect();
        }
      });
    });
  }
  ngAfterViewInit() {
    const legacy = argoLegacyDestination(location.pathname, location.search);
    if (legacy) {
      void this.router.navigateByUrl(legacy, { replaceUrl: true });
      return;
    }
    this.ready = true;
    void this.connect();
  }
  private valid(epoch: number, subject: string) {
    return (
      !this.disposed &&
      this.epoch === epoch &&
      this.auth.subject() === subject &&
      this.auth.hasValidToken() &&
      this.perspective.isAdmin()
    );
  }
  private async session(write = false): Promise<{ expiresAt: string }> {
    const response = await this.http.request(
      SESSION,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: write ? 'manage' : 'read' }),
        cache: 'no-store',
      },
      18000,
    );
    const body = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new AgentApiError(
        response.status,
        String(body.error || '관리 화면 인증을 확인하십시오.'),
        body.reason,
      );
    return body;
  }
  async connect() {
    if (
      this.disposed ||
      this.busy() ||
      !this.ready ||
      !this.auth.hasValidToken() ||
      !this.perspective.isAdmin()
    )
      return;
    this.clear();
    const epoch = this.epoch,
      subject = this.auth.subject();
    const controller = new AbortController();
    this.controller = controller;
    this.expiredOnce = false;
    this.busy.set(true);
    this.error.set('');
    try {
      const session = await this.session();
      if (!this.valid(epoch, subject)) return;
      const original = await originalModule();
      if (!this.valid(epoch, subject)) return;
      const cleanup = await original.mount(
        this.host.nativeElement,
        {
          expired: () => void this.expired(),
          logout: () => void this.auth.logout(),
          beforeWrite: (method, path, payload) => this.prepareWrite(method, path, payload),
        },
        controller.signal,
      );
      if (!this.valid(epoch, subject)) {
        cleanup();
        return;
      }
      this.disposeNative = cleanup;
      this.scheduleRenewal(session.expiresAt, epoch, subject);
    } catch (error) {
      if (this.valid(epoch, subject))
        this.error.set(
          error instanceof Error ? error.message : '원본 관리 화면을 연결하지 못했습니다.',
        );
    } finally {
      if (this.valid(epoch, subject)) this.busy.set(false);
    }
  }
  private scheduleRenewal(expiresAt: string, epoch: number, subject: string) {
    if (this.renewal) clearTimeout(this.renewal);
    const delay = Date.parse(expiresAt) - Date.now() - 45000;
    if (!Number.isFinite(delay) || delay < 1000) {
      this.clear();
      this.error.set('로그인 세션을 갱신한 뒤 다시 연결하십시오.');
      return;
    }
    this.renewal = setTimeout(async () => {
      if (!this.valid(epoch, subject)) return;
      try {
        const session = await this.session();
        if (this.valid(epoch, subject)) this.scheduleRenewal(session.expiresAt, epoch, subject);
      } catch {
        if (this.valid(epoch, subject)) await this.expired();
      }
    }, delay);
  }
  private async expired() {
    if (this.expiredOnce || this.disposed) return;
    this.expiredOnce = true;
    this.clear();
    this.error.set('로그인을 갱신한 뒤 원본 관리 화면에 다시 연결하십시오.');
    await this.auth.reAuthenticate();
  }
  private async prepareWrite(
    method: string,
    path: string,
    payload: { body: unknown; snapshot?: { uid: string; generation: number } },
  ): Promise<{ reason: string; idempotencyKey: string; intent: string }> {
    if (
      this.disposed ||
      this.pending ||
      this.preparing ||
      !/^(POST|PUT|PATCH|DELETE)$/.test(method) ||
      !/^\/[a-zA-Z0-9]/.test(path)
    )
      return Promise.reject(new StepUpCancelled());
    const reservation = {};
    this.preparing = reservation;
    try {
      const epoch = this.epoch,
        subject = this.auth.subject(),
        key = crypto.randomUUID();
      const response = await this.http.request(
        INTENTS,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ method, path: '/api/v1' + path, ...payload, idempotencyKey: key }),
          cache: 'no-store',
        },
        20000,
      );
      const value = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new AgentApiError(
          response.status,
          String(value.error || '현재 권한으로 이 관리 작업을 검토하지 못했습니다.'),
          value.reason,
        );
      if (!this.valid(epoch, subject) || this.pending) throw new StepUpCancelled();
      const session = await this.session();
      if (!this.valid(epoch, subject) || this.pending || this.preparing !== reservation)
        throw new StepUpCancelled();
      this.scheduleRenewal(session.expiresAt, epoch, subject);
      return new Promise((resolve, reject) => {
        this.pending = { subject, key, intent: String(value.intent), resolve, reject };
        this.reason = '';
        this.writeError.set('');
        this.writeTarget.set(
          method +
            ' ' +
            path +
            ' · ' +
            value.review?.project +
            ' / ' +
            value.review?.destination +
            ' · 대상 ' +
            value.review?.uid +
            ' · 개정 ' +
            value.review?.revision,
        );
        this.writePrepared.set(true);
        this.writeOpen.set(true);
      });
    } finally {
      if (this.preparing === reservation) this.preparing = null;
    }
  }
  async confirmWrite() {
    const pending = this.pending;
    if (!pending || this.writeBusy() || this.reason.trim().length < 8) return;
    const reason = this.reason.trim(),
      epoch = this.epoch;
    const valid = () => this.pending === pending && this.valid(epoch, pending.subject);
    this.writeBusy.set(true);
    this.writeError.set('');
    try {
      const session = await this.stepUp.withStepUp(
        () => this.session(true),
        'Argo CD 관리 작업',
        this,
        valid,
      );
      if (!valid()) return;
      this.scheduleRenewal(session.expiresAt, epoch, pending.subject);
      if (!valid()) return;
      this.pending = null;
      this.writeOpen.set(false);
      this.writePrepared.set(false);
      this.reason = '';
      pending.resolve({ reason, idempotencyKey: pending.key, intent: pending.intent });
    } catch (error) {
      if (valid())
        this.writeError.set(error instanceof Error ? error.message : '추가 인증을 확인하십시오.');
    } finally {
      this.writeBusy.set(false);
    }
  }
  cancelWrite() {
    this.stepUp.cancel(this);
    const pending = this.pending;
    this.pending = null;
    this.writeOpen.set(false);
    this.writePrepared.set(false);
    this.writeBusy.set(false);
    this.reason = '';
    pending?.reject(new StepUpCancelled());
  }
  private clear() {
    this.epoch++;
    this.preparing = null;
    this.controller?.abort();
    this.controller = null;
    this.disposeNative?.();
    this.disposeNative = null;
    if (this.renewal) clearTimeout(this.renewal);
    this.renewal = null;
    this.cancelWrite();
    this.busy.set(false);
  }
  ngOnDestroy() {
    this.disposed = true;
    this.clear();
  }
}
