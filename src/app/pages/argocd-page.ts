import { ChangeDetectionStrategy, Component, computed, effect, inject, HostListener, OnDestroy, signal, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { combineLatest } from 'rxjs';
import { ArgoResourceCanvas, ResourceView } from './argocd-resource-canvas';
import { argoFavoritesKey, readArgoFavorites, writeArgoFavorites } from './argocd-favorites';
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
  APPLICATION_FACETS, ApplicationFacet, ApplicationFilters, applicationSummary, applicationPreviewSummary, applicationFacetCounts, ApplicationCondition, ApplicationSearchSuggestion, applicationConditions, applicationConditionLabel, applicationSearchInput, applicationSearchSuggestions, addApplicationCondition, removeApplicationCondition,
  applicationFilterQuery, readApplicationFilters, emptyApplicationFilters, filterApplicationCatalog, applicationSyncState, argoLabel, argoTone, flattenArgoTree, resourceKey } from './argocd-native-model';

const API = '/api/platform/argocd/applications';
@Component({
  selector: 'os-argocd-page',
  host: {'[class.native-tree-document]': "detailPage && tab() === 'resources' && resourceView() === 'tree'"},
  imports: [CommonModule, FormsModule, RouterLink, ClarityModule, CarbonIcon, ArgoResourceCanvas],
  templateUrl: './argocd-page.html', styleUrl: './argocd-page.scss', changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArgoCdPage implements OnDestroy {
  private readonly http = inject(HttpService);
  readonly auth = inject(AuthService);
  private readonly perspective = inject(PerspectiveService);
  private readonly stepUp = inject(AuthStepUpService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly detailPage = this.route.snapshot.data['argoMode'] === 'detail';
  readonly listPage = this.route.snapshot.data['argoMode'] === 'list';
  readonly resourceView = signal<ResourceView>(['tree','list','pods'].includes(this.route.snapshot.queryParamMap.get('view') || '') ? this.route.snapshot.queryParamMap.get('view') as ResourceView : 'tree');
  readonly icons = MANAGEMENT_CARBON_ICONS;
  readonly applications = signal<ArgoApplication[]>([]);
  readonly checkedAt = signal(''); readonly busy = signal(false); readonly error = signal('');
  readonly selected = signal(this.detailPage ? this.route.snapshot.paramMap.get('name') || '' : this.route.snapshot.queryParamMap.get('app') || '');
  readonly tab = signal<ArgoTab>(ARGO_TABS.includes(this.route.snapshot.queryParamMap.get('tab') as ArgoTab) ? this.route.snapshot.queryParamMap.get('tab') as ArgoTab : this.detailPage ? 'resources' : 'overview');
  readonly catalogFilters = signal<ApplicationFilters>(emptyApplicationFilters());
  readonly favorites = signal<string[]>([]); readonly favoriteError = signal('');
  readonly facetDefinitions = APPLICATION_FACETS;
  readonly facetCounts = computed(() => Object.fromEntries(APPLICATION_FACETS.map(f => [f.id, applicationFacetCounts(this.applications(), this.effectiveFilters(), this.favorites(), f.id)])) as Record<ApplicationFacet, Record<string, number>>);
  readonly searchDraft = signal(''); readonly searchFocused = signal(false); readonly suggestionIndex = signal(0);
  readonly effectiveFilters = computed(() => this.searchDraft().trim() && !applicationSearchInput(this.searchDraft()) ? {...this.catalogFilters(),search:this.searchDraft().trim().slice(0,500)} : this.catalogFilters());
  readonly searchSuggestions = computed(() => applicationSearchSuggestions(this.applications(), this.catalogFilters(), this.favorites(), this.searchDraft()));
  readonly searchConditions = computed(() => applicationConditions(this.catalogFilters()));
  readonly conditionLabel = applicationConditionLabel;
  readonly activeSuggestionId = computed(() => this.searchFocused() && this.searchSuggestions().length ? 'argo-search-option-' + Math.min(this.suggestionIndex(), this.searchSuggestions().length - 1) : null);
  readonly catalogQuery = computed(() => applicationFilterQuery(this.effectiveFilters()));
  readonly syncHistoryQuery = computed(() => ({...this.catalogQuery(), tab: 'history'}));
  readonly detailQuery = computed(() => ({...this.catalogQuery(), view: 'tree'}));
  readonly filtersActive = computed(() => { const f=this.effectiveFilters(); return !!(f.search || f.project || f.favoritesOnly || f.attentionOnly || f.sync.length || f.health.length || f.operation.length || f.labels.length || f.conditions.length); });
  readonly projects = computed(() => [...new Set(this.applications().map(a => a.project).filter(Boolean))] as string[]);
  readonly filtered = computed(() => filterApplicationCatalog(this.applications(), this.effectiveFilters(), this.favorites()));
  readonly summary = computed(() => applicationSummary(this.applications()));
  readonly detail = signal<ArgoDetail | null>(null);
  readonly detailBusy = signal(false); readonly detailError = signal('');
  readonly active = computed(() => this.detail()?.application || this.applications().find(a => a.name === this.selected()) || null);
  readonly previewSummary = computed(() => {const app=this.active();return app?applicationPreviewSummary(app):null;});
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
  readonly syncApplication = signal<ArgoApplication | null>(null);
  readonly syncResultTarget = signal('');
  readonly releaseApplication = signal<ArgoApplication | null>(null);
  readonly syncState = applicationSyncState;
  private syncTrigger: HTMLElement | null = null;
  private releaseTrigger: HTMLElement | null = null;
  readonly syncFrozen = signal(false);
  readonly previewOpen = computed(() => !this.detailPage && !!this.selected() && this.auth.hasValidToken() && this.perspective.isAdmin());
  readonly previewBlocked = computed(() => this.syncOpen() || this.stepUp.open());
  private previewTrigger: HTMLElement | null = null;
  readonly selectedNode = signal<ArgoNode | null>(null);
  readonly tabs: Array<{ id: ArgoTab; label: string; icon: keyof typeof MANAGEMENT_CARBON_ICONS }> = [
    { id: 'overview', label: '개요', icon: 'dashboard' }, { id: 'resources', label: '자원 관계', icon: 'assembly-cluster' },
    { id: 'diff', label: '선언·차이', icon: 'arrows-horizontal' }, { id: 'events', label: '이벤트', icon: 'notification' },
    { id: 'logs', label: '파드 로그', icon: 'document' }, { id: 'history', label: '배포 이력', icon: 'execution-history' },
  ];
  readonly label = argoLabel; readonly tone = argoTone; readonly time = formatKstDateTime; readonly key = resourceKey;
  private epoch = 0; private detailEpoch = 0; private sectionEpoch = 0; private disposed = false; private identity = ''; private wasAdmin = false; private favoritesOwner = '';
  private controller: AbortController | null = null; private detailController: AbortController | null = null; private sectionController: AbortController | null = null;
  private syncKey = ''; private syncTarget: { name: string; uid: string; generation: number; subject: string } | null = null;
  private syncInput: object | null = null;
  private readonly timer = setInterval(() => { if (!document.hidden && !this.syncOpen()) void this.refresh(); }, 30000);
  readonly nodeBusy = signal(false); readonly nodeError = signal(''); readonly nodeLive = signal<unknown>(null);
  readonly nodeTab = signal<'summary'|'live'|'desired'|'diff'>('summary');
  private nodeController: AbortController | null = null; private nodeEpoch = 0;
  private nodeFocus: HTMLElement | null = null;
  private readonly querySubscription = combineLatest([this.route.paramMap, this.route.queryParamMap]).subscribe(([path,params]) => {
    const restored=readApplicationFilters(params);
    if (JSON.stringify(applicationFilterQuery(restored)) !== JSON.stringify(applicationFilterQuery(this.catalogFilters()))) this.searchDraft.set('');
    this.catalogFilters.set(restored); this.suggestionIndex.set(0);
    const name = this.detailPage ? path.get('name') || '' : params.get('app') || '';
    const rawTab = params.get('tab') as ArgoTab;
    const tab = this.detailPage ? ARGO_TABS.includes(rawTab) ? rawTab : 'resources' : 'overview';
    if (!this.detailPage && params.has('tab')) void this.router.navigate([], {relativeTo:this.route,queryParams:{tab:null},queryParamsHandling:'merge',replaceUrl:true});
    const view = params.get('view');
    this.resourceView.set(['tree','list','pods'].includes(view || '') ? view as ResourceView : 'tree');
    if (name !== this.selected()) { this.closeSync(); this.closeRelease(); this.selected.set(name); this.resetDetail(); if (name && this.detailPage) void this.loadDetail(); }
    if (this.tab() !== tab) { this.tab.set(tab); if (this.detailPage && this.detail()) void this.loadSection(); }
    this.synchronizeNode();
  });
  constructor() {
    effect(() => {
      const subject = this.auth.subject(), admin = this.perspective.isAdmin(), tokenValid = this.auth.hasValidToken(), authorizationReady = this.auth.authorizationReady(); this.auth.tokenExp();
      untracked(() => {
        // Additional authentication briefly reloads authorization for the same
        // valid subject. Do not confuse that pending read with actual revocation.
        if (this.identity === subject && tokenValid && !authorizationReady) return;
        const valid = !!subject && admin && tokenValid;
        if (this.identity !== subject || this.wasAdmin !== admin || !valid || this.favoritesOwner !== subject) {
          this.epoch++; this.controller?.abort(); this.applications.set([]); this.checkedAt.set(''); this.error.set(''); this.busy.set(false); this.resetDetail(); this.closeSync(); this.closeRelease();
          this.identity = subject; this.wasAdmin = admin;
          this.favoritesOwner = valid ? subject : '';
          this.favorites.set([]); this.favoriteError.set('');
          if (valid) this.restoreFavorites();
          if (valid) void this.refresh();
        }
      });
    });
  }
  updateSearchDraft(value:string):void { this.searchDraft.set(value.slice(0,2048)); this.suggestionIndex.set(0); this.searchFocused.set(true); }
  chooseSearchSuggestion(option:ApplicationSearchSuggestion):void {
    if (option.kind === 'field') { this.searchDraft.set(option.value); this.suggestionIndex.set(0); this.searchFocused.set(true); return; }
    if (option.kind === 'text') this.catalogFilters.update(f=>({...f,search:option.value}));
    else if (option.field) this.catalogFilters.update(f=>addApplicationCondition(f,{field:option.field!,value:option.value}));
    this.searchDraft.set(''); this.searchFocused.set(false); this.suggestionIndex.set(0); this.saveCatalogQuery();
  }
  searchKey(event:KeyboardEvent):void {
    if (event.isComposing) return;
    const options=this.searchSuggestions();
    if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); this.searchFocused.set(false); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); this.searchFocused.set(true);
      this.suggestionIndex.set(options.length ? (this.suggestionIndex() + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length : 0);
      requestAnimationFrame(()=>{ const id=this.activeSuggestionId(); if(id) document.getElementById(id)?.scrollIntoView({block:'nearest'}); });
    } else if (event.key === 'Enter' && options.length) { event.preventDefault(); this.chooseSearchSuggestion(options[Math.min(this.suggestionIndex(),options.length-1)]); }
  }
  removeSearchCondition(condition:ApplicationCondition):void { this.catalogFilters.set(removeApplicationCondition(this.effectiveFilters(),condition)); this.searchDraft.set(''); this.saveCatalogQuery(); }
  clearSearchText():void { this.catalogFilters.update(f=>({...f,search:''})); this.saveCatalogQuery(); }
  setCatalogFilter(key: 'search' | 'project' | 'favoritesOnly' | 'attentionOnly', value: string | boolean): void {
    this.catalogFilters.set({...this.effectiveFilters(), [key]: value}); this.searchDraft.set(''); this.saveCatalogQuery(key === 'search');
  }
  toggleCatalogFacet(key: ApplicationFacet | 'labels', value: string): void {
    this.catalogFilters.update(f => ({...f, [key]: f[key].includes(value) ? f[key].filter(v => v !== value) : [...f[key], value]}));
    this.saveCatalogQuery();
  }
  resetCatalogFilters(): void { this.searchDraft.set(''); this.searchFocused.set(false); this.catalogFilters.set(emptyApplicationFilters()); this.saveCatalogQuery(); }
  private saveCatalogQuery(replaceUrl = false): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: this.catalogQuery(), queryParamsHandling: 'merge', replaceUrl });
  }
  toggleFavorite(app: ArgoApplication): void {
    const subject = this.auth.subject();
    if (!subject || subject !== this.identity || !this.auth.hasValidToken() || !this.perspective.isAdmin()) return;
    const next = this.favorites().includes(app.name) ? this.favorites().filter(name => name !== app.name) : [...this.favorites(), app.name];
    this.favorites.set(next);
    try { writeArgoFavorites(localStorage, subject, next); this.favoriteError.set(''); }
    catch { this.favoriteError.set('즐겨찾기를 브라우저에 저장하지 못했습니다. 현재 화면에서만 유지됩니다.'); }
  }
  private restoreFavorites(): void {
    try { this.favorites.set(readArgoFavorites(localStorage, this.auth.subject())); this.favoriteError.set(''); }
    catch { this.favorites.set([]); this.favoriteError.set('저장된 즐겨찾기를 읽지 못했습니다. 브라우저의 저장소 설정을 확인하세요.'); }
  }
  @HostListener('window:storage', ['$event']) onFavoritesStorage(event: StorageEvent): void {
    if (this.auth.subject() && this.auth.hasValidToken() && this.perspective.isAdmin() && (event.key === null || event.key === argoFavoritesKey(this.auth.subject()))) this.restoreFavorites();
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
      if (this.detailPage && this.selected()) await this.loadDetail();
    } catch (error) { if (current()) this.error.set(this.message(error)); }
    finally { if (current()) this.busy.set(false); }
  }
  choose(app: ArgoApplication, event?: Event): void {
    this.previewTrigger = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    if (app.name === this.selected()) return;
    this.closeSync(); this.selected.set(app.name); this.resetDetail(); this.saveQuery(); void this.refresh();
  }
  closePreview(): void {
    if (this.detailPage || this.previewBlocked() || !this.selected()) return;
    const previous = this.selected(), trigger = this.previewTrigger;
    this.selected.set(''); this.resetDetail();
    void this.router.navigate([], {relativeTo:this.route,queryParams:{app:null,tab:null,node:null},queryParamsHandling:'merge'}).then(() => {
      requestAnimationFrame(() => {
        const target = trigger?.isConnected ? trigger : document.getElementById('argo-preview-' + previous);
        target?.focus({preventScroll:true});
      });
    });
  }
  selectTab(tab: ArgoTab): void { if (this.detailPage) { void this.router.navigate([], { relativeTo: this.route, queryParams: {tab:tab === 'resources' ? null : tab,node:null},queryParamsHandling:'merge'}); return; } if (this.tab() === tab) return; this.tab.set(tab); this.saveQuery(); void this.loadSection(); }
  private saveQuery(): void { void this.router.navigate([], { relativeTo: this.route, queryParams: { app: this.selected() || null, tab: this.detailPage ? this.tab() : null, auto: null, nativeReturn: null, view: null }, queryParamsHandling: 'merge', replaceUrl: true }); }
  private resetDetail(): void {
    this.nodeController?.abort(); this.nodeEpoch++; this.nodeLive.set(null); this.nodeError.set(''); this.nodeBusy.set(false);
    this.detailEpoch++; this.sectionEpoch++; this.detailController?.abort(); this.sectionController?.abort(); this.detail.set(null); this.managed.set([]);
    this.events.set([]); this.operations.set([]); this.logs.set([]); this.proof.set(null); this.selectedResource.set(''); this.selectedNode.set(null);
    this.pod.set(''); this.container.set(''); this.logsLoaded.set(false); this.detailError.set(''); this.sectionError.set(''); this.sectionBusy.set(false); this.detailBusy.set(false); this.resourceSearch.set(''); this.syncResult.set('');
  }
  async loadDetail(): Promise<void> {
    const name = this.selected(); if (!this.detailPage || !name || this.disposed) return;
    if(this.detailPage && this.route.snapshot.paramMap.get('appnamespace') && this.route.snapshot.paramMap.get('appnamespace') !== 'argocd') { this.detailError.set('이 애플리케이션 네임스페이스는 관리 대상으로 등록되지 않았습니다.'); return; }
    const epoch = ++this.detailEpoch, subject = this.auth.subject(); this.detailController?.abort(); const controller = new AbortController(); this.detailController = controller;
    const current = () => !this.disposed && epoch === this.detailEpoch && this.selected() === name && this.auth.subject() === subject;
    this.detailBusy.set(true);
    try {
      const value = await this.request<ArgoDetail>('/' + encodeURIComponent(name), { signal: controller.signal });
      if (!current()) return;
      this.detail.set(value); this.detailError.set(''); this.synchronizeNode();
      if (!this.pods().some(p => p.name === this.pod())) { this.pod.set(this.pods()[0]?.name || ''); this.logs.set([]); this.logsLoaded.set(false); }
      if (this.tab() !== 'logs') await this.loadSection();
    } catch (error) { if (current()) this.detailError.set(this.message(error)); }
    finally { if (current()) this.detailBusy.set(false); }
  }
  async loadSection(): Promise<void> {
    const name = this.selected(), tab = this.tab(); if (!this.detailPage || !name || this.disposed) return;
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
  inspectNode(node: ArgoNode): void {
    if (!this.detailPage) { this.selectedNode.set(node); return; }
    this.nodeFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void this.router.navigate([], {relativeTo:this.route,queryParams:{node:node.uid},queryParamsHandling:'merge'});
  }
  private synchronizeNode(): void {
    if (!this.detailPage || !this.detail()) return;
    const uid = this.route.snapshot.queryParamMap.get('node');
    if (!uid) { this.nodeController?.abort();this.nodeEpoch++;this.selectedNode.set(null);this.nodeBusy.set(false);this.nodeError.set('');this.nodeLive.set(null);return; }
    const app=this.detail()!.application;
    const node = uid === 'application:' + app.name ? {uid,group:'argoproj.io',kind:'Application',name:app.name,namespace:'argocd',health:app.health || 'Unknown',parents:[],createdAt:null,message:'',info:[]} as ArgoNode : this.detail()!.tree.nodes.find(n => n.uid === uid);
    if (!node) { this.nodeController?.abort();this.nodeEpoch++;this.selectedNode.set(null);this.nodeBusy.set(false);this.nodeError.set('선택한 자원이 최신 조회 결과에 없습니다.');return; }
    if(this.selectedNode()?.uid === node.uid) { this.selectedNode.set(node);return; }
    this.selectedNode.set(node);this.nodeTab.set('summary');this.nodeLive.set(null);this.nodeError.set('');
    if(node.kind === 'Application') {this.nodeLive.set(app);return;}
    void this.loadNode(node);
  }
  private async loadNode(node: ArgoNode): Promise<void> {
    this.nodeController?.abort();const controller=new AbortController();this.nodeController=controller;
    const epoch=++this.nodeEpoch, name=this.selected(),subject=this.auth.subject();
    const current=()=>!this.disposed && this.nodeEpoch===epoch && this.selected()===name && this.selectedNode()?.uid===node.uid && this.auth.subject()===subject;
    this.nodeBusy.set(true);this.managed.set([]);
    const results=await Promise.allSettled([
      this.request<{manifest:unknown}>('/'+encodeURIComponent(name)+'/resource?uid='+encodeURIComponent(node.uid),{signal:controller.signal}),
      this.request<{items:ArgoManaged[]}>('/'+encodeURIComponent(name)+'/resources',{signal:controller.signal})
    ]);
    if(!current())return;
    if(results[0].status==='fulfilled')this.nodeLive.set(results[0].value.manifest);else this.nodeError.set(this.message(results[0].reason));
    if(results[1].status==='fulfilled'){this.managed.set(results[1].value.items);this.selectedResource.set(resourceKey(node));}
    else this.nodeError.set([this.nodeError(),'Git 선언: '+this.message(results[1].reason)].filter(Boolean).join(' '));
    this.nodeBusy.set(false);
  }
  readonly nodeManaged = computed(()=>{const node=this.selectedNode();return node ? this.managed().find(r=>resourceKey(r)===resourceKey(node)) : undefined;});
  refreshNode(): void { const node=this.selectedNode();if(node && node.kind !== 'Application')void this.loadNode(node); }
  closeNode(): void { void this.router.navigate([], {relativeTo:this.route,queryParams:{node:null},queryParamsHandling:'merge'});requestAnimationFrame(()=>this.nodeFocus?.isConnected && this.nodeFocus.focus()); }
  @HostListener('document:keydown.escape') escapeNode() {
    if(this.previewOpen() && !this.previewBlocked()) this.closePreview();
    else if(this.detailPage && this.selectedNode() && !this.syncOpen()) this.closeNode();
  }
  setView(view: ResourceView): void { void this.router.navigate([], {relativeTo:this.route,queryParams:{view,tab:null},queryParamsHandling:'merge'}); }
  changeApplication(name: string): void { void this.router.navigate(['/argocd/applications','argocd',name],{queryParams:{...this.catalogQuery(),view:this.resourceView()}}); }

  openNodeLogs(node: ArgoNode): void { this.pod.set(node.name); this.logs.set([]); this.logsLoaded.set(false); this.selectTab('logs'); }
  async compare(hard: boolean): Promise<void> {
    const name = this.selected(), epoch = this.epoch; if (!name || this.comparing()) return;
    this.comparing.set(true); this.detailError.set('');
    try { await this.request('/' + encodeURIComponent(name) + '/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hard }) }, 25000); if (epoch === this.epoch && name === this.selected()) await this.refresh(); }
    catch (error) { if (epoch === this.epoch && name === this.selected()) this.detailError.set(this.message(error)); }
    finally { this.comparing.set(false); }
  }
  openRelease(app: ArgoApplication, event?: Event): void {
    if (this.syncOpen() || !this.auth.hasValidToken() || !this.perspective.isAdmin() || app.managedBy !== 'agent-release-control') return;
    this.releaseTrigger = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.releaseApplication.set(app);
  }
  closeRelease(): void {
    if (!this.releaseApplication()) return;
    this.releaseApplication.set(null);
    const trigger = this.releaseTrigger; this.releaseTrigger = null;
    requestAnimationFrame(() => trigger?.isConnected && trigger.focus({preventScroll:true}));
  }
  releaseManagementRoute(app: ArgoApplication): string {
    return app.name === 'rcc-cc1-openclaw-system' ? '/agent/system' : app.name === 'rcc-cc1-openclaw-personal' ? '/agent/gateways' : '/agent/version';
  }
  async openSync(app: ArgoApplication | null = this.detail()?.application || null, event?: Event): Promise<void> {
    if (!app || !app.uid || !app.generation || this.syncState(app).kind !== 'ready' || this.syncOpen() || this.syncBusy() || this.busy() || this.detailBusy() || this.error() || this.detailError() || !this.auth.hasValidToken() || !this.perspective.isAdmin()) return;
    this.syncTrigger = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.syncApplication.set(app);
    this.syncTarget = { name: app.name, uid: app.uid, generation: app.generation, subject: this.auth.subject() };
    this.syncKey = crypto.randomUUID(); this.syncInput = null; this.syncFrozen.set(false); this.syncOpen.set(true); this.syncError.set(''); this.syncReason.set(''); this.proof.set(null);
    this.syncBusy.set(true); const target = this.syncTarget;
    try { const proof = await this.request<DeliveryProof>('/' + encodeURIComponent(app.name) + '/delivery'); if (!this.disposed && this.auth.subject() === target.subject && this.syncTarget === target && this.syncOpen()) this.proof.set(proof); }
    catch (error) { if (this.syncTarget === target) this.syncError.set(this.message(error)); }
    finally { if (this.syncTarget === target) this.syncBusy.set(false); }
  }
  closeSync(): void { this.stepUp.cancel(this); this.syncOpen.set(false); this.syncTarget = null; this.syncApplication.set(null); this.syncBusy.set(false); this.syncInput = null; this.syncFrozen.set(false); this.syncError.set(''); this.syncReason.set(''); this.proof.set(null); const trigger=this.syncTrigger;this.syncTrigger=null;requestAnimationFrame(()=>trigger?.isConnected && trigger.focus({preventScroll:true})); }
  async submitSync(): Promise<void> {
    const target = this.syncTarget, proof = this.proof();
    if (!target || !proof || this.syncBusy() || this.syncReason().trim().length < 8) return;
    const valid = () => !this.disposed && this.syncOpen() && this.syncTarget === target && this.auth.subject() === target.subject && this.auth.hasValidToken() && this.perspective.isAdmin() && (!this.detailPage || this.selected() === target.name);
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
      this.syncResultTarget.set(target.name);
      this.closeSync(); if (this.detailPage) this.selectTab('history'); await this.refresh();
    } catch (error) { if (valid()) this.syncError.set(this.message(error) + (this.syncInput ? ' 같은 요청 식별자를 유지하며, 중복 적용하지 않습니다.' : '')); }
    finally { if (this.syncTarget === target) this.syncBusy.set(false); }
  }
  json(value: unknown): string { return value === undefined ? '—' : JSON.stringify(value, null, 2); }
  short(value: string | null | undefined): string { return value ? value.slice(0, 12) : '—'; }
  private message(error: unknown): string { return error instanceof Error ? error.message : '현재 정보를 읽지 못했습니다. 다시 조회하십시오.'; }
  ngOnDestroy(): void { this.disposed = true; this.epoch++; this.detailEpoch++; this.sectionEpoch++; this.controller?.abort(); this.detailController?.abort(); this.sectionController?.abort(); this.nodeController?.abort();this.nodeEpoch++;this.stepUp.cancel(this); clearInterval(this.timer); this.querySubscription.unsubscribe(); }
}
