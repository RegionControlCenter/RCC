import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, signal } from '@angular/core';

@Component({
  selector: 'os-directus-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (status() === 'ready') {
      <iframe src="/directus/admin/files" title="Directus"></iframe>
    } @else {
      <div class="session-gate" role="status">
        @if (status() === 'checking') {
          <p>Directus 로그인 상태를 확인하고 있습니다.</p>
        } @else if (status() === 'signed-out') {
          <p>Directus를 사용하려면 Okta 로그인이 필요합니다.</p>
          <a class="btn btn-primary" href="/directus/auth/login/okta?redirect=%2Fstudio%2Fdirectus">Okta로 로그인</a>
        } @else {
          <p>Directus 로그인 상태를 확인할 수 없습니다.</p>
          <button class="btn btn-primary" type="button" (click)="checkSession()">다시 확인</button>
        }
      </div>
    }
  `,
  styles: [`
    :host { display: block; flex: 1 1 auto; min-width: 0; min-height: 0; }
    iframe { display: block; width: 100%; height: 100%; border: 0; background: white; }
    .session-gate { display: grid; place-content: center; justify-items: center; gap: 1rem; height: 100%; background: white; }
    .session-gate p { margin: 0; }
  `],
})
export class DirectusPage implements OnInit, OnDestroy {
  readonly status = signal<'checking' | 'ready' | 'signed-out' | 'error'>('checking');
  private readonly abortController = new AbortController();

  ngOnInit(): void {
    void this.checkSession();
  }

  ngOnDestroy(): void {
    this.abortController.abort();
  }

  async checkSession(): Promise<void> {
    this.status.set('checking');
    try {
      const response = await fetch('/directus/users/me?fields=id', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: this.abortController.signal,
      });
      if (!this.abortController.signal.aborted) {
        this.status.set(response.ok ? 'ready' : response.status === 401 ? 'signed-out' : 'error');
      }
    } catch {
      if (!this.abortController.signal.aborted) this.status.set('error');
    }
  }
}
