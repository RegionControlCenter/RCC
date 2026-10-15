import { formatKstDateTime } from '../core/kst-date-time';
import { ChangeDetectionStrategy, Component, OnDestroy, computed, effect, inject, signal, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { HttpService } from '../core/http.service';
import { AuthService } from '../core/auth.service';
import { clusterView, emptyDashboard, fleetSummary, hostView, loadDashboard, MAX_CLUSTER_READS, mergeDashboard } from './rcc-dashboard-model';

@Component({
  selector: 'polyon-rcc-overview',
  imports: [CommonModule, RouterLink, ClarityModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './rcc-overview.html',
  styleUrl: './rcc-overview.css',
})
export class RccOverviewPage implements OnDestroy {
  private readonly http = inject(HttpService);
  private readonly auth = inject(AuthService);
  readonly data = signal(emptyDashboard());
  readonly now = signal(Date.now());
  readonly refreshing = signal(false);
  readonly lastAttempt = signal<number | null>(null);
  readonly maxClusters = MAX_CLUSTER_READS;
  readonly clusters = computed(() => this.data().clusters.map(c => clusterView(c, this.now())));
  readonly hosts = computed(() => (this.data().hosts.value ?? []).map(h => hostView(h, this.now())));
  readonly summary = computed(() => fleetSummary(this.data(), this.now()));
  readonly catalogLimited = computed(() => (this.data().profiles.value?.length ?? 0) > MAX_CLUSTER_READS);
  private controller: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly clock = setInterval(() => this.now.set(Date.now()), 5000);
  private disposed = false;
  private generation = 0;
  private identity = '';
  private readonly visible = () => { if (document.visibilityState === 'visible') void this.refresh(); };

  constructor() {
    document.addEventListener('visibilitychange', this.visible);
    effect(() => {
      const subject = this.auth.subject();
      this.auth.tokenExp();
      untracked(() => {
        if (this.identity !== subject || !this.auth.hasValidToken()) {
          this.generation++; this.controller?.abort(); this.controller = null;
          if (this.timer) clearTimeout(this.timer);
          this.data.set(emptyDashboard()); this.refreshing.set(false); this.identity = subject;
        }
        if (subject && this.auth.hasValidToken()) void this.refresh();
      });
    });
  }
  async refresh(): Promise<void> {
    if (this.disposed || this.refreshing() || !this.auth.hasValidToken()) return;
    if (this.timer) clearTimeout(this.timer);
    const generation = ++this.generation, identity = this.auth.subject();
    this.controller?.abort();
    const controller = new AbortController(); this.controller = controller;
    this.refreshing.set(true); this.lastAttempt.set(Date.now()); this.now.set(Date.now());
    try {
      await loadDashboard(async (path, signal) => {
        const r = await this.http.request(path, { method: 'GET', signal, cache: 'no-store' }, 12000);
        if (!r.ok) throw { status: r.status };
        return r.json();
      }, controller.signal, data => {
        if (!this.disposed && generation === this.generation && identity === this.auth.subject()) { this.data.set(mergeDashboard(this.data(), data)); this.now.set(Date.now()); }
      });
    } finally {
      if (!this.disposed && generation === this.generation) {
        this.refreshing.set(false);
        this.timer = setTimeout(() => {
          if (document.visibilityState === 'visible') void this.refresh();
          else this.scheduleVisible();
        }, 30000);
      }
    }
  }
  private scheduleVisible(): void {
    if (this.disposed) return;
    this.timer = setTimeout(() => document.visibilityState === 'visible' ? void this.refresh() : this.scheduleVisible(), 30000);
  }
  ngOnDestroy(): void {
    this.disposed = true; this.generation++; this.controller?.abort();
    if (this.timer) clearTimeout(this.timer);
    clearInterval(this.clock); document.removeEventListener('visibilitychange', this.visible);
  }
  count(n: number | null | undefined): string { return typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('ko-KR') : '—'; }
  decimal(n: number | null | undefined, digits = 2): string { return typeof n === 'number' && Number.isFinite(n) ? n.toFixed(digits) : '—'; }
  percent(n: number | null | undefined): string { return typeof n === 'number' && Number.isFinite(n) ? n.toFixed(1) + '%' : '—'; }
  bytes(n: number): string { return (n / 1024 ** 3).toFixed(1) + ' GiB'; }
  time(n: number | null): string { return formatKstDateTime(n); }
  age(n: number | null): string { return n === null ? '수신 기록 없음' : n < 60 ? n + '초 전' : n < 3600 ? Math.floor(n / 60) + '분 전' : n < 86400 ? Math.floor(n / 3600) + '시간 전' : Math.floor(n / 86400) + '일 전'; }
  uptime(n: number | null): string { return n === null ? '—' : n >= 86400 ? Math.floor(n / 86400) + '일 ' + Math.floor(n % 86400 / 3600) + '시간' : n >= 3600 ? Math.floor(n / 3600) + '시간 ' + Math.floor(n % 3600 / 60) + '분' : Math.floor(n / 60) + '분'; }
}
