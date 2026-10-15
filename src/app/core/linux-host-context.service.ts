import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { AuthService } from './auth.service';

export interface ManagedLinuxHost {
  hostId: string;
  displayName?: string;
  hostname?: string;
  reportState?: string;
}
export const LINUX_HOST_SECTIONS = [
  { label: '요약', items: [{ id: 'overview', label: '호스트 개요' }] },
  { label: '관측', items: [{ id: 'metrics', label: '자원 추이' }, { id: 'services', label: '서비스' }, { id: 'journal', label: '시스템 로그' }] },
  { label: '보안', items: [{ id: 'sshban', label: '접속 보호' }] },
  { label: '유지보수', items: [{ id: 'updates', label: '업데이트' }, { id: 'reboot', label: '재부팅' }, { id: 'osimage', label: '운영체제 이미지' }] },
  { label: '구성', items: [{ id: 'network', label: '네트워크' }, { id: 'storage', label: '스토리지' }] },
  { label: '이력', items: [{ id: 'operations', label: '작업 이력' }] },
] as const;
export const validHostSection = (id: string | null): string =>
  LINUX_HOST_SECTIONS.some(g => g.items.some(i => i.id === id)) ? id! : 'overview';

/** Selection is presentation state, never a credential or control-center switch. */
@Injectable({ providedIn: 'root' })
export class LinuxHostContextService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly selected = signal(new URLSearchParams(window.location.search).get('host') || '');
  readonly section = signal(validHostSection(new URLSearchParams(window.location.search).get('section')));
  readonly hosts = signal<ManagedLinuxHost[]>([]);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly truncated = signal(false);
  private pending = false;

  load(): void {
    if (this.pending) return;
    this.pending = true;
    this.loading.set(true);
    const token = this.auth.token();
    this.http.get<{ items: ManagedLinuxHost[]; truncated?: boolean }>('/api/plugins/linux-host-manager/control-centers/cc1/hosts', {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }).subscribe({
      next: value => {
        this.pending = false;
        this.loading.set(false);
        this.hosts.set(Array.isArray(value.items) ? value.items : []);
        this.truncated.set(value.truncated === true);
        if (!this.selected() && this.hosts().length) this.selected.set(this.hosts()[0].hostId);
        this.error.set(this.hosts().some(h => h.hostId === this.selected()) ? '' :
          (this.hosts().length ? '선택한 호스트가 현재 목록에 없습니다.' : '등록된 호스트가 없습니다.'));
      },
      error: () => {
        this.pending = false;
        this.loading.set(false);
        this.hosts.set([]);
        this.error.set('호스트 목록을 조회하지 못했습니다. 다시 시도해 주세요.');
      },
    });
  }

  syncFromUrl(): void {
    const query = new URLSearchParams(window.location.search);
    if (query.has('host')) this.selected.set(query.get('host') || '');
    this.section.set(validHostSection(query.get('section')));
    if (this.hosts().length) this.error.set(this.hosts().some(h => h.hostId === this.selected()) ? '' : '선택한 호스트가 현재 목록에 없습니다.');
  }

  select(id: string): void {
    if (!this.hosts().some(h => h.hostId === id)) {
      this.error.set('등록된 호스트를 선택해 주세요.');
      return;
    }
    this.selected.set(id);
    this.error.set('');
    this.navigate(this.section());
  }

  navigate(section: string): void {
    this.section.set(validHostSection(section));
    const query = new URLSearchParams(window.location.search);
    query.set('host', this.selected());
    if (this.section() === 'overview') query.delete('section');
    else query.set('section', this.section());
    query.delete('cluster');
    void this.router.navigateByUrl('/cc/hosts?' + query.toString());
  }
}
