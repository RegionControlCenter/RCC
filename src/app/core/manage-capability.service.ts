import { Injectable, inject, signal } from '@angular/core';
import { HttpService } from './http.service';

export type ManageFeature = 'extensions' | 'cli' | 'cliCredentials' | 'agent' | 'observability'
  | 'catalog' | 'apis' | 'beszel' | 'giteaChange' | 'externalChannels';
export type ManageFeaturePhase =
  | 'checking'
  | 'available'
  | 'degraded'
  | 'restricted'
  | 'not-configured';

export interface ManageFeatureState {
  phase: ManageFeaturePhase;
  label: string;
  detail: string;
  observedAt: string;
}

interface FeatureProbe {
  feature: ManageFeature;
  path: string;
}

const PROBES: readonly FeatureProbe[] = [
  { feature: 'extensions', path: '/api/admin/plugins/catalog' },
  { feature: 'cli', path: '/api/cli/index.json' },
  { feature: 'cliCredentials', path: '/api/identity/cli/tokens' },
  { feature: 'agent', path: '/api/agent/health' },
  { feature: 'observability', path: '/api/admin/observability/status' },
  { feature: 'catalog', path: '/api/catalog/entities?limit=1' },
  { feature: 'apis', path: '/api/catalog/entities?filter=kind=api&limit=1' },
  { feature: 'beszel', path: '/api/admin/bbss/status' },
  { feature: 'giteaChange', path: '/api/platform/gitea/status' },
  { feature: 'externalChannels', path: '/api/notifications/summary' },
];

const INITIAL_STATE: Readonly<Record<ManageFeature, ManageFeatureState>> = Object.freeze({
  extensions: {
    phase: 'checking',
    label: '확인 중',
    detail: 'Extension 제어 API를 확인하고 있습니다.',
    observedAt: '',
  },
  cli: {
    phase: 'checking',
    label: '확인 중',
    detail: 'CLI 배포 인덱스를 확인하고 있습니다.',
    observedAt: '',
  },
  cliCredentials: { phase: 'checking', label: '확인 중', detail: 'API 토큰 관리 권한을 확인하고 있습니다.', observedAt: '' },
  agent: {
    phase: 'checking',
    label: '확인 중',
    detail: 'AI 에이전트 상태를 확인하고 있습니다.',
    observedAt: '',
  },
  observability: {
    phase: 'checking',
    label: '확인 중',
    detail: 'HIS Binding 소비 API를 확인하고 있습니다.',
    observedAt: '',
  },
  catalog: { phase: 'checking', label: '확인 중', detail: 'Catalog 자산을 확인하고 있습니다.', observedAt: '' },
  apis: { phase: 'checking', label: '확인 중', detail: 'API 자산을 확인하고 있습니다.', observedAt: '' },
  beszel: { phase: 'checking', label: '확인 중', detail: 'Beszel 배포 상태를 확인하고 있습니다.', observedAt: '' },
  giteaChange: { phase: 'checking', label: '확인 중', detail: '변경 통제 상태를 확인하고 있습니다.', observedAt: '' },
  externalChannels: { phase: 'checking', label: '확인 중', detail: '외부 채널 상태를 확인하고 있습니다.', observedAt: '' },
});

/**
 * `/manage` optional feature availability is derived from the exact same-origin
 * contracts the target pages consume. This prevents a deployment from
 * advertising a menu merely because its Angular route exists while the
 * required runtime or delivery artifact is absent.
 */
@Injectable({ providedIn: 'root' })
export class ManageCapabilityService {
  private readonly http = inject(HttpService);
  private inFlight: Promise<void> | null = null;
  private lastLoadedAt = 0;

  readonly states = signal<Readonly<Record<ManageFeature, ManageFeatureState>>>(INITIAL_STATE);

  load(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    if (Date.now() - this.lastLoadedAt < 60_000) return Promise.resolve();
    this.inFlight = Promise.all(PROBES.map((probe) => this.probe(probe)))
      .then((results) => {
        this.states.set(Object.fromEntries(results) as Record<ManageFeature, ManageFeatureState>);
        this.lastLoadedAt = Date.now();
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  state(feature: ManageFeature): ManageFeatureState {
    return this.states()[feature];
  }

  isNavigable(feature: ManageFeature): boolean {
    return (
      this.state(feature).phase !== 'checking' && this.state(feature).phase !== 'not-configured'
    );
  }

  private async probe(probe: FeatureProbe): Promise<readonly [ManageFeature, ManageFeatureState]> {
    const observedAt = new Date().toISOString();
    try {
      const response = await this.http.request(probe.path, { cache: 'no-store' });
      if (response.status === 404) {
        return [
          probe.feature,
          {
            phase: 'not-configured',
            label: '미구성',
            detail: `${probe.path} 계약이 현재 배포에 없습니다.`,
            observedAt,
          },
        ];
      }
      if (response.status === 401 || response.status === 403) {
        return [
          probe.feature,
          {
            phase: 'restricted',
            label: '권한 필요',
            detail: `기능은 배포되어 있으나 현재 세션이 HTTP ${response.status}로 제한되었습니다.`,
            observedAt,
          },
        ];
      }
      if (!response.ok) {
        return [
          probe.feature,
          {
            phase: 'degraded',
            label: '저하',
            detail: `기능 계약이 HTTP ${response.status} 상태입니다.`,
            observedAt,
          },
        ];
      }

      if (probe.feature === 'cliCredentials') {
        const body = await response.json().catch(() => null);
        if (!Array.isArray(body?.pats)) {
          return [probe.feature, { phase: 'degraded', label: '확인 불가',
            detail: 'API 토큰 관리 응답을 확인할 수 없습니다.', observedAt }];
        }
      }

      if (probe.feature === 'catalog' || probe.feature === 'apis') {
        const items = await response.clone().json().catch(() => []);
        if (!Array.isArray(items) || items.length === 0) {
          return [probe.feature, {
            phase: 'not-configured', label: '미구성',
            detail: '현재 배포에 조회 가능한 자산이 없습니다.', observedAt,
          }];
        }
      }
      if (probe.feature === 'beszel') {
        const body = await response.clone().json().catch(() => ({}));
        const service = body?.services?.find?.((entry: { id?: string }) => entry.id === 'beszel');
        if (!service || service.state === 'NotConfigured') {
          return [probe.feature, {
            phase: 'not-configured', label: '미구성',
            detail: '이 제어센터에는 Beszel 수집기가 설치되지 않았습니다.', observedAt,
          }];
        }
      }

      if (probe.feature === 'agent') {
        const body = (await response.clone().json().catch(() => ({}))) as {
          status?: string;
          label?: string;
        };
        if (body.status === 'llm-key-missing') {
          return [probe.feature, {
            phase: 'not-configured', label: 'LLM 키 미설정',
            detail: '관리자가 AI 에이전트 → LLM · API 키에서 LLM 공급자와 API 키를 설정해야 대화를 시작할 수 있습니다.', observedAt,
          }];
        }
        if (body.status === 'disabled') {
          return [probe.feature, {
            phase: 'restricted', label: '비활성',
            detail: '관리자가 AI 에이전트를 비활성화했습니다.', observedAt,
          }];
        }
      }

      return [
        probe.feature,
        {
          phase: 'available',
          label: '사용 가능',
          detail: `${probe.path} 계약이 응답했습니다.`,
          observedAt,
        },
      ];
    } catch (error) {
      return [
        probe.feature,
        {
          phase: 'degraded',
          label: '확인 불가',
          detail: `기능 상태 조회 실패: ${String(error)}`,
          observedAt,
        },
      ];
    }
  }
}
