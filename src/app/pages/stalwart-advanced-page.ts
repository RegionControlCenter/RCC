import {
  Component,
  ChangeDetectionStrategy,
  OnDestroy,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { JsonPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { CdkTrapFocus } from '@angular/cdk/a11y';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HttpService } from '../core/http.service';
import { AuthService } from '../core/auth.service';
import { AuthStepUpService } from '../core/auth-step-up.service';

type Row = Record<string, any>;
type Feature = { id: string; title: string; description: string };
const FEATURES: Feature[] = [
  {
    id: 'dashboard',
    title: '운영 대시보드',
    description: '실제 메일 서버 상태와 수집 시작 이후의 관측 기록입니다.',
  },
  {
    id: 'tenants',
    title: '조직 관리',
    description:
      '도메인·구성원·권한·메일함 용량을 조직별로 배정합니다. 메일 처리 서버와 물리 저장소는 공유합니다.',
  },
  {
    id: 'inbound',
    title: '수신 이력',
    description:
      '수신 연결·처리·저장 관측 기록을 조회합니다. 수집 이전 기록이나 원문 전체가 자동 복원되지는 않습니다.',
  },
  {
    id: 'outbound',
    title: '발신 이력',
    description: '대기·배달 시도·실패·완료 기록을 확인합니다. 접수와 최종 배달은 구분됩니다.',
  },
  {
    id: 'live',
    title: '실시간 추적',
    description: '새로 수집되는 메일 처리 이벤트를 실시간으로 확인합니다.',
  },
  {
    id: 'tracing-store',
    title: '추적 기록 보관',
    description: '추적 수집 여부·보관 기간·최대 기록 수를 설정합니다.',
  },
  {
    id: 'metrics-store',
    title: '시계열 지표',
    description:
      '서버에서 직접 수집한 지표를 조회합니다. 오래된 구간은 시간별 평균으로 보관합니다.',
  },
  {
    id: 'classifier',
    title: '인공지능 스팸 분류',
    description: '선택한 모델로 받은 메일을 분류하고, 명시적으로 선택하면 스팸함으로 이동합니다.',
  },
  {
    id: 'alerts',
    title: '운영 경보',
    description:
      '지표 조건·지속 시간을 기준으로 경보를 발생시키고 복구·확인을 기록합니다. 알림은 이 관리 화면에서 확인합니다.',
  },
  {
    id: 'models',
    title: '분류 모델 연결',
    description:
      'RCC에 등록된 언어 모델을 연결합니다. 제공자 인증 정보는 기존 서버 보관소에 유지됩니다.',
  },
  {
    id: 'masked',
    title: '마스킹 주소',
    description: '실제 계정으로 수신되는 무작위 별칭 주소를 만들고 사용 여부·만료일을 관리합니다.',
  },
  {
    id: 'archive',
    title: '메일 보관·복원',
    description:
      '일반 사용자 메일함의 원문 사본을 암호화하여 보관하고 복원합니다. 주기 수집 방식이며 법적 보존·삭제 불가 저장소는 아닙니다.',
  },
];
const CONFIG: Record<string, Row[]> = {
  'tracing-store': [
    { key: 'enabled', label: '추적 수집', type: 'checkbox' },
    { key: 'retentionDays', label: '보관 기간 (일)', type: 'number', min: 1, max: 365 },
    { key: 'maxEvents', label: '최대 기록 수', type: 'number', min: 1000, max: 2000000 },
  ],
  'metrics-store': [
    { key: 'enabled', label: '서버 지표 수집', type: 'checkbox' },
    { key: 'intervalSeconds', label: '수집 간격 (초)', type: 'number', min: 15, max: 3600 },
    { key: 'retentionDays', label: '보관 기간 (일)', type: 'number', min: 1, max: 365 },
  ],
  archive: [
    { key: 'enabled', label: '원문 사본 수집', type: 'checkbox' },
    { key: 'intervalSeconds', label: '확인 간격 (초)', type: 'number', min: 5, max: 3600 },
    {
      key: 'retentionDays',
      label: '보관 기간 (일, 0은 자동 삭제 안 함)',
      type: 'number',
      min: 0,
      max: 3650,
    },
    { key: 'maxMessageMiB', label: '메일당 최대 크기 (MiB)', type: 'number', min: 1, max: 100 },
    { key: 'backfill', label: '기존 메일도 수집', type: 'checkbox' },
  ],
  classifier: [
    { key: 'enabled', label: '자동 분류 사용', type: 'checkbox' },
    {
      key: 'threshold',
      label: '스팸 판정 임계값 (0.5~1)',
      type: 'number',
      min: 0.5,
      max: 1,
      step: 0.01,
    },
    { key: 'maxPerMinute', label: '분당 최대 분류 수', type: 'number', min: 1, max: 30 },
    {
      key: 'maxCharacters',
      label: '모델에 전달할 본문 최대 글자 수',
      type: 'number',
      min: 1000,
      max: 20000,
    },
  ],
};
@Component({
  selector: 'os-stalwart-advanced',
  imports: [RouterLink, FormsModule, JsonPipe, CdkTrapFocus],
  templateUrl: './stalwart-advanced-page.html',
  styleUrl: './stalwart-advanced-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StalwartAdvancedPage implements OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly http = inject(HttpService);
  readonly auth = inject(AuthService);
  private readonly stepUp = inject(AuthStepUpService);
  readonly feature = signal('dashboard');
  readonly manifest = signal<Row>({ features: [], organizations: [] });
  readonly inventory = signal<Row>({ domains: [], accounts: [] });
  readonly data = signal<Row>({});
  readonly detail = signal<Row | null>(null);
  readonly loading = signal(false);
  readonly writing = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly dirty = signal(false);
  readonly editor = signal('');
  readonly running = signal(false);
  readonly liveRows = signal<Row[]>([]);
  readonly metric = signal<Row>({ items: [] });
  readonly confirmation = signal<{ path: string; body: Row; label: string } | null>(null);
  draft: Row = {};
  configDraft: Row = {};
  query = '';
  metricName = 'mail.queue.pending';
  organizationId = '';
  hours = 24;
  testText = '내일 회의 안건과 일정입니다.';
  testSubject = '회의 안내';
  testModel = '';
  testResult = signal<Row | null>(null);
  targetAccount = '';
  targetMailbox = '';
  mailboxes = signal<Row[]>([]);
  private controller: AbortController | null = null;
  private stream: AbortController | null = null;
  private epoch = 0;
  private disposed = false;
  private identity = '';
  private lastFeature = '';
  private cursor = '';
  readonly page = () => FEATURES.find((f) => f.id === this.feature()) || FEATURES[0];
  readonly navigation = () => FEATURES.filter((f) => this.manifest()['features'].includes(f.id));
  readonly fields = () => CONFIG[this.feature()] || [];
  readonly mfaOpen = () => this.stepUp.open();
  readonly isAdmin = () => this.manifest()['administrator'] === true;
  private readonly subscription = this.route.paramMap.subscribe((p) => {
    this.feature.set(p.get('feature') || this.route.snapshot.data['feature'] || 'dashboard');
  });
  private restoringQuery = false;
  readonly listPage = signal(1);
  private readonly querySubscription = this.route.queryParamMap.subscribe((p) => {
    if (this.restoringQuery) return;
    if (this.dirty() && !this.canLeave()) {
      this.restoringQuery = true;
      void this.router
        .navigate([], {
          relativeTo: this.route,
          queryParams: { id: this.draft['id'] || 'new', q: this.query || null },
          replaceUrl: true,
        })
        .finally(() => (this.restoringQuery = false));
      return;
    }
    this.query = p.get('q') || '';
    this.listPage.set(Math.min(10000, Math.max(1, Number(p.get('page')) || 1)));
    this.hours = [1, 24, 168, 720].includes(Number(p.get('h'))) ? Number(p.get('h')) : 24;
    if (this.lastFeature === this.feature()) void this.load();
  });
  constructor() {
    window.addEventListener('beforeunload', this.beforeUnload);
    effect(() => {
      const subject = this.auth.subject(),
        valid = this.auth.hasValidToken(),
        ready = this.auth.authorizationReady(),
        feature = this.feature();
      this.auth.tokenExp();
      untracked(() => {
        if (!valid || !subject) {
          this.cancel();
          this.clear();
          return;
        }
        if (!ready) return;
        if (this.identity && this.identity !== subject) {
          this.cancel();
          this.clear();
        }
        if (this.identity === subject && this.lastFeature === feature) return;
        this.identity = subject;
        this.lastFeature = feature;
        void this.load();
      });
    });
  }
  canLeave() {
    return !this.dirty() || window.confirm('저장하지 않은 변경을 버리고 이동하시겠습니까?');
  }
  private readonly beforeUnload = (event: BeforeUnloadEvent) => {
    if (this.dirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  private cancel() {
    this.epoch++;
    this.controller?.abort();
    this.stream?.abort();
    this.running.set(false);
    this.loading.set(false);
  }
  private clear() {
    this.manifest.set({ features: [], organizations: [] });
    this.inventory.set({ domains: [], accounts: [] });
    this.data.set({});
    this.detail.set(null);
    this.draft = {};
    this.configDraft = {};
    this.editor.set('');
    this.confirmation.set(null);
    this.dirty.set(false);
    this.identity = '';
    this.lastFeature = '';
    this.liveRows.set([]);
    this.cursor = '';
    this.metric.set({ items: [] });
    this.testResult.set(null);
    this.targetAccount = '';
    this.targetMailbox = '';
    this.mailboxes.set([]);
    this.testText = '내일 회의 안건과 일정입니다.';
    this.testSubject = '회의 안내';
    this.testModel = '';
    this.stepUp.cancel(this);
  }
  private current(epoch: number, subject: string) {
    return (
      !this.disposed &&
      this.epoch === epoch &&
      this.auth.subject() === subject &&
      this.auth.hasValidToken()
    );
  }
  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const epoch = this.epoch,
      subject = this.auth.subject();
    const response = await this.http.request(
      '/api/platform/mail-extensions' + path,
      { ...init, signal: init.signal || this.controller?.signal },
      120000,
    );
    if (!this.current(epoch, subject)) throw new DOMException('요청을 취소했습니다.', 'AbortError');
    if (!response.ok) {
      let body: Row = {};
      try {
        body = await response.json();
      } catch {}
      if (!this.current(epoch, subject))
        throw new DOMException('요청을 취소했습니다.', 'AbortError');
      if (body['requiresMfa']) {
        await this.stepUp.request('메일 고급 관리', this, true);
        throw Error('추가 인증을 완료했습니다. 내용을 확인하고 작업을 다시 선택하십시오.');
      }
      throw Error(body['error'] || '메일 관리 연결을 확인하세요.');
    }
    return response;
  }
  private async json(path: string, init: RequestInit = {}): Promise<Row> {
    const epoch = this.epoch,
      subject = this.auth.subject(),
      value = await (await this.request(path, init)).json();
    if (!this.current(epoch, subject)) throw new DOMException('요청을 취소했습니다.', 'AbortError');
    return value;
  }
  async load() {
    if (this.disposed || !this.auth.hasValidToken()) return;
    this.cancel();
    const epoch = this.epoch,
      subject = this.auth.subject();
    this.controller = new AbortController();
    const signal = this.controller.signal,
      active = () =>
        !this.disposed &&
        !signal.aborted &&
        epoch === this.epoch &&
        subject === this.auth.subject();
    this.loading.set(true);
    this.error.set('');
    this.data.set({});
    this.manifest.set({ features: [], organizations: [] });
    this.inventory.set({ domains: [], accounts: [] });
    this.testResult.set(null);
    this.editor.set('');
    this.detail.set(null);
    this.dirty.set(false);
    this.confirmation.set(null);
    this.draft = {};
    try {
      const [manifest, inventory] = await Promise.all([
        this.json('/manifest', { signal }),
        this.json('/inventory', { signal }),
      ]);
      if (!active()) return;
      this.manifest.set(manifest);
      this.inventory.set(inventory);
      if (!manifest['features'].includes(this.feature()))
        throw Error('이 관리 기능에 대한 권한이 없습니다.');
      const f = this.feature();
      let result: Row = {};
      if (f === 'dashboard') result = await this.json('/overview', { signal });
      else if (['inbound', 'outbound'].includes(f))
        result = await this.json(
          '/events?direction=' +
            f +
            '&q=' +
            encodeURIComponent(this.query) +
            '&offset=' +
            (this.listPage() - 1) * 100 +
            '&from=' +
            (Date.now() - this.hours * 3600000),
          { signal },
        );
      else if (f === 'live') result = {};
      else if (f === 'tenants') result = await this.json('/organizations', { signal });
      else if (['masked', 'models', 'alerts', 'classifier', 'archive'].includes(f))
        result = await this.json(
          '/' +
            f +
            (f === 'archive'
              ? '?q=' + encodeURIComponent(this.query) + '&offset=' + (this.listPage() - 1) * 100
              : ''),
          { signal },
        );
      else
        result = await this.json('/config/' + (f === 'tracing-store' ? 'tracing' : 'metrics'), {
          signal,
        });
      if (!active()) return;
      this.data.set(result);
      this.configDraft = { ...(result['config'] || result) };
      if (f === 'classifier') {
        const models = await this.json('/models', { signal });
        if (!active()) return;
        this.data.set({ ...result, models: models['items'] });
      }
      if (f === 'metrics-store') await this.loadMetric();
      const selected = this.route.snapshot.queryParamMap.get('id');
      if (selected) await this.openSelected(selected);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (active())
        this.error.set(error instanceof Error ? error.message : '상태를 확인하지 못했습니다.');
    } finally {
      if (active()) this.loading.set(false);
    }
  }
  rows(): Row[] {
    return this.data()['items'] || this.data()['history'] || [];
  }
  filtered(rows: Row[]) {
    const q = this.query.trim().toLowerCase();
    return rows.filter((row) => !q || JSON.stringify(row).toLowerCase().includes(q));
  }
  label(id: string) {
    return this.inventory()['domains'].find((d: Row) => d['id'] === id)?.['name'] || id;
  }
  profileLabel(id: string) {
    const p = this.data()['profiles']?.find((profile: Row) => profile['id'] === id);
    return p ? `${p['label']} · ${p['model']}` : '모델 연결을 확인하세요.';
  }
  accountLabel(id: string) {
    return this.inventory()['accounts'].find((a: Row) => a['id'] === id)?.['email'] || id;
  }
  date(value: any) {
    return value && Number.isFinite(new Date(value).getTime())
      ? new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false })
      : '—';
  }
  bytes(n: number) {
    return n >= 1073741824
      ? (n / 1073741824).toFixed(2) + ' GiB'
      : n >= 1048576
        ? (n / 1048576).toFixed(1) + ' MiB'
        : (n || 0) + ' B';
  }
  applySearch() {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { q: this.query || null, id: null, page: null, h: this.hours },
      queryParamsHandling: 'merge',
    });
  }
  pageBy(delta: number) {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { page: this.listPage() + delta, id: null },
      queryParamsHandling: 'merge',
    });
  }
  async select(id: string) {
    if (this.dirty() && !this.canLeave()) return;
    this.dirty.set(false);
    await this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { id },
      queryParamsHandling: 'merge',
    });
  }
  async openSelected(id: string) {
    const f = this.feature();
    if (['inbound', 'outbound', 'live'].includes(f)) {
      this.detail.set(await this.json('/events/' + encodeURIComponent(id)));
      return;
    }
    if (f === 'archive') {
      this.targetAccount = '';
      this.targetMailbox = '';
      this.mailboxes.set([]);
      this.detail.set(await this.json('/archive/' + encodeURIComponent(id)));
      return;
    }
    const existing = (f === 'alerts' ? this.data()['rules'] : this.rows()).find(
      (r: Row) => r['id'] === id,
    );
    if (id !== 'new' && !existing) throw Error('항목을 찾을 수 없습니다.');
    this.beginEditor(f, existing);
  }
  closeDetail() {
    this.dirty.set(false);
    this.detail.set(null);
    this.editor.set('');
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { id: null },
      queryParamsHandling: 'merge',
    });
  }
  beginEditor(kind: string, item?: Row) {
    this.editor.set(kind);
    const defaults: Record<string, Row> = {
      tenants: { version: 0, name: '', domainIds: [], members: [], quotaGiB: 100, enabled: true },
      masked: {
        version: 0,
        accountId: this.inventory()['accounts'][0]?.['id'] || '',
        domainId: this.inventory()['accounts'][0]?.['domainId'] || '',
        label: '',
        prefix: 'private',
        expiresAt: '',
        enabled: true,
      },
      models: {
        version: 0,
        name: '',
        profileId: this.data()['profiles']?.[0]?.['id'] || '',
        enabled: true,
      },
      alerts: {
        version: 0,
        name: '',
        organizationId: null,
        metric: 'mail.queue.pending',
        operator: 'gt',
        threshold: 0,
        windowMinutes: 5,
        forSeconds: 60,
        aggregation: 'latest',
        severity: 'warning',
        enabled: true,
      },
    };
    this.draft = JSON.parse(JSON.stringify(item || defaults[kind] || {}));
    if (kind === 'masked' && this.draft['expiresAt'])
      this.draft['expiresAt'] = new Date(
        new Date(this.draft['expiresAt']).getTime() -
          new Date(this.draft['expiresAt']).getTimezoneOffset() * 60000,
      )
        .toISOString()
        .slice(0, 16);
    this.dirty.set(false);
  }
  changeDomain(id: string, checked: boolean) {
    const ids = new Set(this.draft['domainIds']);
    if (checked) ids.add(id);
    else ids.delete(id);
    this.draft['domainIds'] = [...ids];
    this.dirty.set(true);
  }
  addMember() {
    this.draft['members'].push({ subject: '', role: 'reader' });
    this.dirty.set(true);
  }
  removeMember(index: number) {
    this.draft['members'].splice(index, 1);
    this.dirty.set(true);
  }
  maskedAccount() {
    this.draft['domainId'] =
      this.inventory()['accounts'].find((a: Row) => a['id'] === this.draft['accountId'])?.[
        'domainId'
      ] || '';
    this.dirty.set(true);
  }
  planConfig() {
    const kind = (
      {
        'tracing-store': 'tracing',
        'metrics-store': 'metrics',
        archive: 'archive',
        classifier: 'classifier',
      } as Row
    )[this.feature()];
    const body = { ...this.configDraft };
    for (const field of this.fields())
      if (field['type'] === 'number') body[field['key']] = Number(body[field['key']]);
    delete body['id'];
    this.confirmation.set({
      path: '/config/' + kind,
      body,
      label:
        '설정 저장' +
        (kind === 'archive' && body['retentionDays'] > 0
          ? ' · 기간이 지난 보관 사본은 자동 삭제됩니다.'
          : ''),
    });
  }
  planEditor() {
    const f = this.editor(),
      d = this.draft;
    const allowed: Record<string, string[]> = {
      tenants: ['version', 'name', 'domainIds', 'members', 'quotaGiB', 'enabled'],
      models: ['version', 'name', 'profileId', 'enabled'],
      masked: ['version', 'accountId', 'domainId', 'label', 'prefix', 'expiresAt', 'enabled'],
      alerts: [
        'version',
        'name',
        'organizationId',
        'metric',
        'operator',
        'threshold',
        'windowMinutes',
        'forSeconds',
        'aggregation',
        'severity',
        'enabled',
      ],
    };
    const body = Object.fromEntries(allowed[f].map((k) => [k, d[k]]));
    if (f === 'masked')
      body['expiresAt'] = d['expiresAt'] ? new Date(d['expiresAt']).toISOString() : null;
    this.confirmation.set({
      path: '/' + (f === 'tenants' ? 'organizations' : f) + (d['id'] ? '/' + d['id'] : ''),
      body,
      label: '변경 적용',
    });
  }
  planAction(path: string, body: Row, label: string) {
    this.confirmation.set({ path, body, label });
  }
  async confirm() {
    const plan = this.confirmation();
    if (!plan || this.writing()) return;
    const subject = this.auth.subject(),
      epoch = this.epoch;
    this.writing.set(true);
    this.error.set('');
    try {
      const result = await this.json(plan.path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-OS-Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify(plan.body),
        signal: this.controller?.signal,
      });
      if (subject !== this.auth.subject() || epoch !== this.epoch) return;
      this.confirmation.set(null);
      this.notice.set('처리 결과를 확인했습니다.');
      if (plan.path.endsWith('/test')) this.testResult.set(result);
      else {
        this.dirty.set(false);
        await this.router.navigate([], {
          relativeTo: this.route,
          queryParams: { id: null },
          queryParamsHandling: 'merge',
        });
        await this.load();
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (subject === this.auth.subject() && epoch === this.epoch) {
        this.error.set(error instanceof Error ? error.message : '처리 결과를 확인하세요.');
        this.confirmation.set(null);
      }
    } finally {
      this.writing.set(false);
    }
  }
  async loadMetric() {
    const selection = [this.metricName, this.organizationId, this.hours].join('|');
    try {
      const org = this.organizationId
        ? '&organizationId=' + encodeURIComponent(this.organizationId)
        : '';
      const value = await this.json(
        '/metrics?name=' +
          encodeURIComponent(this.metricName) +
          org +
          '&from=' +
          (Date.now() - this.hours * 3600000),
      );
      if (selection === [this.metricName, this.organizationId, this.hours].join('|'))
        this.metric.set(value);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      this.error.set(error instanceof Error ? error.message : '지표를 조회하지 못했습니다.');
    }
  }
  chart() {
    const rows = this.metric()['items'] || [];
    if (!rows.length) return '';
    const values = rows.map((r: Row) => r['value']),
      min = Math.min(...values),
      max = Math.max(...values),
      start = rows[0]['created'],
      end = rows.at(-1)['created'];
    return rows
      .map(
        (r: Row) =>
          (((r['created'] - start) / Math.max(1, end - start)) * 960 + 20).toFixed(1) +
          ',' +
          (190 - ((r['value'] - min) / Math.max(1, max - min)) * 170).toFixed(1),
      )
      .join(' ');
  }
  async toggleLive() {
    if (this.running()) {
      this.stream?.abort();
      this.running.set(false);
      return;
    }
    this.stream = new AbortController();
    const controller = this.stream,
      subject = this.auth.subject();
    this.running.set(true);
    this.error.set('');
    try {
      const r = await this.request('/live' + (this.cursor ? '?cursor=' + this.cursor : ''), {
          signal: controller.signal,
        }),
        reader = r.body!.getReader(),
        decoder = new TextDecoder();
      let buffer = '';
      while (!controller.signal.aborted && subject === this.auth.subject()) {
        const part = await reader.read();
        if (
          part.done ||
          controller.signal.aborted ||
          subject !== this.auth.subject() ||
          this.disposed
        )
          break;
        buffer += decoder.decode(part.value, { stream: true });
        if (buffer.length > 1048576) throw Error('실시간 응답 범위를 초과했습니다.');
        let end;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const cursor = /^id: (\d+)$/m.exec(block),
            body = /^data: (.+)$/m.exec(block);
          if (cursor) this.cursor = cursor[1];
          if (body) {
            const event = JSON.parse(body[1]);
            this.liveRows.update((rows) =>
              [event, ...rows.filter((r) => r['id'] !== event.id)].slice(0, 300),
            );
          }
        }
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (!controller.signal.aborted)
        this.error.set(
          error instanceof Error
            ? error.message
            : '추적 연결이 끊겼습니다. 다시 시작하면 마지막 위치부터 이어집니다.',
        );
    } finally {
      if (this.stream === controller) this.running.set(false);
    }
  }
  async preview() {
    try {
      const row = this.detail();
      if (row)
        this.detail.set({ ...row, ...(await this.json('/archive/' + row['id'] + '/preview')) });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      this.error.set(error instanceof Error ? error.message : '원문을 확인하지 못했습니다.');
    }
  }
  async download() {
    const epoch = this.epoch,
      subject = this.auth.subject();
    try {
      const row = this.detail();
      if (!row) return;
      const response = await this.request('/archive/' + row['id'] + '/download'),
        bytes = await response.blob();
      if (!this.current(epoch, subject)) return;
      const url = URL.createObjectURL(bytes),
        a = document.createElement('a');
      a.href = url;
      a.download = 'archived-message.eml';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      this.error.set(error instanceof Error ? error.message : '파일을 내려받지 못했습니다.');
    }
  }
  async selectTarget() {
    this.targetMailbox = '';
    this.mailboxes.set([]);
    if (!this.targetAccount) return;
    const target = this.targetAccount;
    try {
      const result = await this.json('/mailboxes/' + target);
      if (this.targetAccount !== target) return;
      this.mailboxes.set(
        result['list'].filter((m: Row) => m['myRights']?.['mayAddItems'] !== false),
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      this.error.set(error instanceof Error ? error.message : '편지함 권한을 확인하세요.');
    }
  }
  canManageOrganization(org: Row) {
    return (
      this.isAdmin() ||
      org['members']?.some(
        (m: Row) => m['subject'] === this.auth.subject() && m['role'] === 'administrator',
      )
    );
  }
  canEditOrganization(org: Row) {
    return (
      this.isAdmin() ||
      org['members']?.some(
        (m: Row) => m['subject'] === this.auth.subject() && m['role'] !== 'reader',
      )
    );
  }
  beginAccount(org: Row, item?: Row) {
    this.editor.set('account');
    this.draft = {
      organizationId: org['id'],
      id: item?.['id'],
      name: item?.['email'] || '',
      description: item?.['description'] || '',
      quotaGiB: item?.['quotaGiB'] || 5,
      enabled: item?.['enabled'] !== false,
      password: '',
    };
    this.dirty.set(false);
  }
  planAccount() {
    const d = this.draft,
      body: Row = { description: d['description'], quotaGiB: d['quotaGiB'], enabled: d['enabled'] };
    if (!d['id']) {
      body['name'] = d['name'];
      body['password'] = d['password'];
    }
    this.planAction(
      '/organizations/' + d['organizationId'] + '/accounts' + (d['id'] ? '/' + d['id'] : ''),
      body,
      '일반 메일 계정 ' + (d['id'] ? '설정 저장' : '생성'),
    );
  }
  ngOnDestroy() {
    this.disposed = true;
    this.cancel();
    this.clear();
    this.subscription.unsubscribe();
    this.querySubscription.unsubscribe();
    window.removeEventListener('beforeunload', this.beforeUnload);
  }
}
