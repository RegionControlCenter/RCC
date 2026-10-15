import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { AuthService } from '../../../core/auth.service';

export interface ManagedCluster {
  id: string;
  clusterUid: string;
  displayName: string;
  controlCenterId: string;
  writerConfigured: boolean;
  writeNamespaces: string[];
}

/** The control center stays CC1; cluster selection does not change operator identity. */
@Injectable({ providedIn: 'root' })
export class ClusterContextService {
  private http = inject(HttpClient);
  private router = inject(Router);
  private auth = inject(AuthService);
  readonly selected = signal(new URLSearchParams(window.location.search).get('cluster') || 'cc1');
  readonly clusters = signal<ManagedCluster[]>([]);
  readonly error = signal('');

  load(): void {
    const token = this.auth.token();
    this.http.get<{ clusters: ManagedCluster[] }>('/api/control-centers/cc1/clusters', {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }).subscribe({
      next: value => {
        this.clusters.set(value.clusters);
        this.error.set(value.clusters.some(c => c.id === this.selected()) ? '' : '선택한 클러스터가 등록되어 있지 않습니다.');
      },
      error: () => this.error.set('관리 대상 목록을 확인할 수 없습니다.'),
    });
  }

  select(id: string): void {
    if (!this.clusters().some(c => c.id === id)) {
      this.error.set('등록되지 않은 대상으로 전환할 수 없습니다.');
      return;
    }
    this.selected.set(id);
    this.error.set('');
    const url = new URL(window.location.href);
    if (id === 'cc1') url.searchParams.delete('cluster');
    else url.searchParams.set('cluster', id);
    void this.router.navigateByUrl(url.pathname + url.search + url.hash, { replaceUrl: true });
  }

  syncFromUrl(): boolean {
    const id = new URLSearchParams(window.location.search).get('cluster') || 'cc1';
    if (id === this.selected()) return false;
    this.selected.set(id);
    this.error.set(this.clusters().some(c => c.id === id) ? '' : '선택한 클러스터가 등록되어 있지 않습니다.');
    return true;
  }
}
