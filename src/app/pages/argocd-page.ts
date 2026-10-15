import { ChangeDetectionStrategy, Component, computed, effect, inject, OnDestroy, signal, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { HttpService } from '../core/http.service';
import { AuthService } from '../core/auth.service';
import { PerspectiveService } from '../core/perspective.service';
import { AuthStepUpService, StepUpCancelled } from '../core/auth-step-up.service';
import { AgentApiError } from '../core/agent.service';
import { formatKstDateTime } from '../core/kst-date-time';
import { CarbonIcon } from '../os/carbon-icon';
import { MANAGEMENT_CARBON_ICONS } from '../os/management-carbon-icons';
import { ARGO_TABS, ArgoApplication, ArgoDetail, ArgoEvent, ArgoManaged, ArgoNode, ArgoOperation, ArgoTab, DeliveryProof,
  applicationSummary, argoLabel, argoTone, filterApplications, flattenArgoTree, resourceKey } from './argocd-native-model';

const API = '/api/platform/argocd/applications';
@Component({
  selector: 'os-argocd-page',
  imports: [CommonModule, FormsModule, RouterLink, ClarityModule, CarbonIcon],
  templateUrl: './argocd-page.html', styleUrl: './argocd-page.scss', changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArgoCdPage implements OnDestroy {
  private readonly http = inject(HttpService);
  readonly auth = inject(AuthService);
  private readonly perspective = inject(PerspectiveService);
  private readonly stepUp = inject(AuthStepUpService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly icons = MANAGEMENT_CARBON_ICONS;
  readonly applications = signal<ArgoApplication[]>([]);
  readonly checkedAt = signal(''); readonly busy = signal(false); readonly error = signal('');
  readonly selected = signal(this.route.snapshot.queryParamMap.get('app') || '');
  readonly tab = signal<ArgoTab>(ARGO_TABS.includes(this.route.snapshot.queryParamMap.get('tab') as ArgoTab) ? this.route.snapshot.queryParamMap.get('tab') as ArgoTab : 'overview');
  readonly search = signal(''); readonly project = signal(''); readonly stateFilter = signal('');
  readonly projects = computed(() => [...new Set(this.applications().map(a => a.project).filter(Boolean))] as string[]);
  readonly filtered = computed(() => filterApplications(this.applications(), this.search(), this.project(), this.stateFilter()));
  readonly summary = computed(() => applicationSummary(this.applications()));
  readonly detail = signal<ArgoDetail | null>(null);
  readonly detailBusy = signal(false); readonly detailError = signal('');
  readonly active = computed(() => this.detail()?.application || this.applications().find(a => a.name === this.selected()) || null);
  readonly resourceSearch = signal('');
  readonly treeRows = computed(() => flattenArgoTree(this.detail()?.tree || { nodes: [], truncated: false }, this.resourceSearch()));
  readonly pods = computed(() => this.detail()?.tree.nodes.filter(n => n.kind === 'Pod') || []);
  readonly managed = signal<ArgoManaged[]>([]); readonly selectedResource = signal('');
  readonly resource = computed(() => this.managed().find(r => resourceKey(r) === this.selectedResource()) || this.managed()[0] || null);
  readonly manifestMode = signal<'live' | 'desired'>('live');
  readonly events = signal<ArgoEvent[]>([]); readonly operations = signal<ArgoOperation[]>([]);
  readonly sectionBusy = signal(false); readonly sectionError = signal('');
  readonly logs = signal<Array<{ at: string | null; text: string }>>([]);
  readonly pod = signal(''); readonly container = signal(''); readonly previous = signal(false); readonly logsLoaded = signal(false);
  readonly proof = signal<DeliveryProof | null>(null);
  readonly syncOpen = signal(false); readonly syncBusy = signal(false); readonly syncError = signal('');
  readonly syncReason = signal(''); readonly syncResult = signal(''); readonly comparing = signal(false);
  readonly syncFrozen = signal(false);
  readonly selectedNode = signal<ArgoNode | null>(null);
  readonly tabs: Array<{ id: ArgoTab; label: string; icon: keyof typeof MANAGEMENT_CARBON_ICONS }> = [
    { id: 'overview', label: '개요', icon: 'dashboard' }, { id: 'resources', label: '자원 관계', icon: 'assembly-cluster' },
    { id: 'diff', label: '선언·차이', icon: 'arrows-horizontal' }, { id: 'events', label: '이벤트', icon: 'notification' },
    { id: 'logs', label: '파드 로그', icon: 'document' }, { id: 'history', label: '배포 이력', icon: 'execution-history' },
  ];
  readonly label = argoLabel; readonly tone = argoTone; readonly time = formatKstDateTime; readonly key = resourceKey;
  private epoch = 0; private detailEpoch = 0; private sectionEpoch = 0; private disposed = false; private identity = ''; private wasAdmin = false;
  private controller: AbortController | null = null; private detailController: AbortController | null = null; private sectionController: AbortController | null = null;
  private syncKey = ''; private syncTarget: { name: string; uid: string; generation: number; subject: string } | null = null;
  private syncInput: object | null = null;
  private readonly timer = setInterval(() => { if (!document.hidden && !this.syncOpen()) void this.refresh(); }, 30000);
  private readonly querySubscription = this.route.queryParamMap.subscribe(params => {
    const name = params.get('app') || '', tab = params.get('tab') as ArgoTab;
    if (name !== this.selected()) { this.closeSync(); this.selected.set(name); this.resetDetail(); if (name) void this.loadDetail(); }
    if (ARGO_TABS.includes(tab) && this.tab() !== tab) { this.tab.set(tab); void this.loadSection(); }
  });
  constructor() {
    effect(() => {
      const subject = this.auth.subject(), admin = this.perspective.isAdmin(); this.auth.tokenExp();
      untracked(() => {
        const valid = !!subject && admin && this.auth.hasValidToken();
        if (this.identity !== subject || this.wasAdmin !== admin || !valid) {
          this.epoch++; this.controller?.abort(); this.applications.set([]); this.checkedAt.set(''); this.error.set(''); this.busy.set(false); this.resetDetail(); this.closeSync();
          this.identity = subject; this.wasAdmin = admin;
          if (valid) void this.refresh();
        }
      });
    });
  }
  private async request<T>(path: string, init: RequestInit = {}, timeout = 18000): Promise<T> {
    const response = await this.http.request(API + path, { cache: 'no-store', ...init }, timeout);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new AgentApiError(response.status, String(body.error || '배포 관리 요청을 처리하지 못했습니다.'), body.reason);
    return body as T;
  }
  async refresh(): Promise<void> {
    if (this.disposed || this.busy() || !this.auth.hasValidToken() || !this.perspective.isAdmin()) return;
    const epoch = this.epoch, subject = this.auth.subject(); const controller = new AbortController(); this.controller = controller;
    const current = () => !this.disposed && epoch === this.epoch && subject === this.auth.subject();
    this.busy.set(true);
    try {
      const value = await this.request<{ applications: ArgoApplication[]; checkedAt: string }>('', { signal: controller.signal });
      if (!current()) return;
      this.applications.set(value.applications); this.checkedAt.set(value.checkedAt); this.error.set('');
      if (!this.selected()) { const first = value.applications[0]; if (first) { this.selected.set(first.name); this.saveQuery(); } }
      if (this.selected()) await this.loadDetail();
    } catch (error) { if (current()) this.error.set(this.message(error)); }
    finally { if (current()) this.busy.set(false); }
  }
  choose(app: ArgoApplication): void {
    if (app.name === this.selected()) return;
    this.closeSync(); this.selected.set(app.name); this.resetDetail(); this.saveQuery(); void this.loadDetail();
  }
  selectTab(tab: ArgoTab): void { if (this.tab() === tab) return; this.tab.set(tab); this.saveQuery(); void this.loadSection(); }
  private saveQuery(): void { void this.router.navigate([], { relativeTo: this.route, queryParams: { app: this.selected() || null, tab: this.tab(), auto: null, nativeReturn: null, view: null }, queryParamsHandling: 'merge', replaceUrl: true }); }
  private resetDetail(): void {
    this.detailEpoch++; this.sectionEpoch++; this.detailController?.abort(); this.sectionController?.abort(); this.detail.set(null); this.managed.set([]);
    this.events.set([]); this.operations.set([]); this.logs.set([]); this.proof.set(null); this.selectedResource.set(''); this.selectedNode.set(null);
    this.pod.set(''); this.container.set(''); this.logsLoaded.set(false); this.detailError.set(''); this.sectionError.set(''); this.sectionBusy.set(false); this.detailBusy.set(false); this.resourceSearch.set(''); this.syncResult.set('');
  }
  async loadDetail(): Promise<void> {
    const name = this.selected(); if (!name || this.disposed) return;
    const epoch = ++this.detailEpoch, subject = this.auth.subject(); this.detailController?.abort(); const controller = new AbortController(); this.detailController = controller;
    const current = () => !this.disposed && epoch === this.detailEpoch && this.selected() === name && this.auth.subject() === subject;
    this.detailBusy.set(true);
    try {
      const value = await this.request<ArgoDetail>('/' + encodeURIComponent(name), { signal: controller.signal });
      if (!current()) return;
      this.detail.set(value); this.detailError.set('');
      if (!this.pods().some(p => p.name === this.pod())) { this.pod.set(this.pods()[0]?.name || ''); this.logs.set([]); this.logsLoaded.set(false); }
      if (this.tab() !== 'logs') await this.loadSection();
    } catch (error) { if (current()) this.detailError.set(this.message(error)); }
    finally { if (current()) this.detailBusy.set(false); }
  }
  async loadSection(): Promise<void> {
    const name = this.selected(), tab = this.tab(); if (!name || this.disposed) return;
    const epoch = ++this.sectionEpoch, subject = this.auth.subject(); this.sectionController?.abort(); const controller = new AbortController(); this.sectionController = controller;
    const current = () => !this.disposed && epoch === this.sectionEpoch && name === this.selected() && subject === this.auth.subject() && tab === this.tab();
    this.sectionBusy.set(true); this.sectionError.set('');
    try {
      const base = '/' + encodeURIComponent(name);
      if (tab === 'diff') { const data = await this.request<{ items: ArgoManaged[] }>(base + '/resources', { signal: controller.signal }); if (current()) this.managed.set(data.items); }
      if (tab === 'events') { const data = await this.request<{ items: ArgoEvent[] }>(base + '/events', { signal: controller.signal }); if (current()) this.events.set(data.items); }
      if (tab === 'history') { const data = await this.request<{ items: ArgoOperation[] }>(base + '/operations', { signal: controller.signal }); if (current()) this.operations.set(data.items); }
    } catch (error) { if (current()) this.sectionError.set(this.message(error)); }
    finally { if (current()) this.sectionBusy.set(false); }
  }
  async loadLogs(): Promise<void> {
    const name = this.selected(), pod = this.pod(), ns = this.active()?.destinationNamespace; if (!name || !pod || !ns || this.sectionBusy()) return;
    const epoch = ++this.sectionEpoch, subject = this.auth.subject(); this.sectionController?.abort(); const controller = new AbortController(); this.sectionController = controller;
    const current = () => !this.disposed && epoch === this.sectionEpoch && name === this.selected() && subject === this.auth.subject() && this.tab() === 'logs' && pod === this.pod();
    this.sectionBusy.set(true); this.sectionError.set(''); this.logs.set([]); this.logsLoaded.set(false);
    try {
      const query = new URLSearchParams({ pod, namespace: ns, previous: String(this.previous()), ...(this.container().trim() ? { container: this.container().trim() } : {}) });
      const value = await this.request<{ items: Array<{ at: string | null; text: string }> }>('/' + encodeURIComponent(name) + '/logs?' + query, { signal: controller.signal });
      if (current()) { this.logs.set(value.items); this.logsLoaded.set(true); }
    } catch (error) { if (current()) this.sectionError.set(this.message(error)); }
    finally { if (current()) this.sectionBusy.set(false); }
  }
  inspectNode(node: ArgoNode): void { this.selectedNode.set(node); }
  openNodeLogs(node: ArgoNode): void { this.pod.set(node.name); this.logs.set([]); this.logsLoaded.set(false); this.selectTab('logs'); }
  async compare(hard: boolean): Promise<void> {
    const name = this.selected(), epoch = this.epoch; if (!name || this.comparing()) return;
    this.comparing.set(true); this.detailError.set('');
    try { await this.request('/' + encodeURIComponent(name) + '/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hard }) }, 25000); if (epoch === this.epoch && name === this.selected()) await this.refresh(); }
    catch (error) { if (epoch === this.epoch && name === this.selected()) this.detailError.set(this.message(error)); }
    finally { this.comparing.set(false); }
  }
  async openSync(): Promise<void> {
    const app = this.detail()?.application;
    if (!app?.syncEnabled || !app.uid || !app.generation || this.syncBusy()) return;
    this.syncTarget = { name: app.name, uid: app.uid, generation: app.generation, subject: this.auth.subject() };
    this.syncKey = crypto.randomUUID(); this.syncInput = null; this.syncFrozen.set(false); this.syncOpen.set(true); this.syncError.set(''); this.syncReason.set(''); this.proof.set(null);
    this.syncBusy.set(true); const target = this.syncTarget;
    try { const proof = await this.request<DeliveryProof>('/' + encodeURIComponent(app.name) + '/delivery'); if (this.syncTarget === target && this.syncOpen()) this.proof.set(proof); }
    catch (error) { if (this.syncTarget === target) this.syncError.set(this.message(error)); }
    finally { if (this.syncTarget === target) this.syncBusy.set(false); }
  }
  closeSync(): void { this.stepUp.cancel(this); this.syncOpen.set(false); this.syncTarget = null; this.syncBusy.set(false); this.syncInput = null; this.syncFrozen.set(false); this.syncError.set(''); this.syncReason.set(''); this.proof.set(null); }
  async submitSync(): Promise<void> {
    const target = this.syncTarget, proof = this.proof();
    if (!target || !proof || this.syncBusy() || this.syncReason().trim().length < 8) return;
    const valid = () => !this.disposed && this.syncOpen() && this.syncTarget === target && this.auth.subject() === target.subject && this.selected() === target.name;
    const body = this.syncInput ||= { uid: target.uid, generation: target.generation, revision: proof.revision, reason: this.syncReason().trim(), idempotencyKey: this.syncKey };
    this.syncFrozen.set(true);
    this.syncBusy.set(true); this.syncError.set('');
    try {
      const result = await this.stepUp.withStepUp(() => {
        if (!valid()) throw new StepUpCancelled();
        return this.request<{ operationId: string; state: string; duplicate: boolean }>('/' + encodeURIComponent(target.name) + '/sync', { method: 'POST', headers: { 'content-type': 'application/json', 'X-OS-Idempotency-Key': this.syncKey }, body: JSON.stringify(body) }, 30000);
      }, '검토된 Argo CD 배포 동기화', this, valid);
      if (!valid()) return;
      this.syncResult.set((result.duplicate ? '기존 요청을 확인했습니다. ' : '동기화 요청을 수락했습니다. ') + '요청 ' + result.operationId + ' · 실제 완료 상태는 배포 이력에서 확인합니다.');
      this.closeSync(); this.selectTab('history'); await this.refresh();
    } catch (error) { if (valid()) this.syncError.set(this.message(error) + (this.syncInput ? ' 같은 요청 식별자를 유지하며, 중복 적용하지 않습니다.' : '')); }
    finally { if (this.syncTarget === target) this.syncBusy.set(false); }
  }
  json(value: unknown): string { return value === undefined ? '—' : JSON.stringify(value, null, 2); }
  short(value: string | null | undefined): string { return value ? value.slice(0, 12) : '—'; }
  private message(error: unknown): string { return error instanceof Error ? error.message : '현재 정보를 읽지 못했습니다. 다시 조회하십시오.'; }
  ngOnDestroy(): void { this.disposed = true; this.epoch++; this.detailEpoch++; this.sectionEpoch++; this.controller?.abort(); this.detailController?.abort(); this.sectionController?.abort(); this.stepUp.cancel(this); clearInterval(this.timer); this.querySubscription.unsubscribe(); }
}
