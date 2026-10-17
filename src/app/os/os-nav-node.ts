import { Component, inject, Input, ChangeDetectionStrategy } from '@angular/core';
import { Router } from '@angular/router';
import { NavNode } from '../core/extension-host.service';
import { CarbonIcon } from './carbon-icon';
import Application16 from '@carbon/icons/es/application/16';

/**
 * os-nav-node — 플러그인이 기여한 재귀 NavNode를 셸 내비에 네이티브로 렌더(임의 깊이).
 * 1차 고정 바에서는 그룹을 펼치지 않고 모든 리프 경로를 직접 링크로 유지한다.
 * 부모 이름은 전체 툴팁/접근성 이름에 포함한다. 기능 안의 2차 메뉴는 변경하지 않는다.
 *
 * 리프 route = '/p/<id>#<해시>' deep-link. 라우팅 처리:
 *  - 다른 페이지에 있으면: 라우터로 이동(플러그인 마운트) → 마운트 시 해시를 읽는다.
 *  - 같은 페이지에 있으면: location.hash를 직접 바꿔 'hashchange'를 발생시킨다.
 *    (Angular routerLink는 fragment 변경을 pushState로 처리해 hashchange가 안 터지므로,
 *     HashRouter 기반 플러그인(Headlamp)이 2번째 이후 메뉴 클릭에 반응하지 않는 문제 해결.)
 */
@Component({
  selector: 'os-nav-node',
  imports: [CarbonIcon],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    @if (node.children?.length) {
      @for (child of node.children; track child.id) {
        <os-nav-node [node]="child" [labelPrefix]="label()" />
      }
    } @else {
      <a class="nav-link" [href]="node.route" (click)="go($event)" [class.active]="isActive()"
        [attr.aria-current]="isActive() ? 'page' : null" [title]="label()" [attr.aria-label]="label()"
        ><os-cicon [icon]="icon" [size]="24" /><span class="os-rail-label">{{ label() }}</span></a
      >
    }
  `,
  styles: [':host { display:contents; }'],
})
export class OsNavNode {
  @Input({ required: true }) node!: NavNode;
  @Input() labelPrefix = '';
  private router = inject(Router);
  /** 고정 바용 폴백 아이콘(플러그인 nav는 아이콘 메타가 없음). */
  readonly icon = Application16;

  label(): string { return this.labelPrefix ? this.labelPrefix + ' · ' + this.node.label : this.node.label; }

  private parts(): [string, string] {
    const [path, hash = ''] = (this.node.route ?? '').split('#');
    return [path, hash];
  }

  isActive(): boolean {
    const [path, hash] = this.parts();
    return window.location.pathname === path && window.location.hash.replace(/^#/, '') === hash;
  }

  go(e: Event): void {
    if (e instanceof MouseEvent && (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) return;
    e.preventDefault();
    const [path, hash] = this.parts();
    if (window.location.pathname === path) {
      // 이미 플러그인 페이지: 해시만 교체 → 네이티브 hashchange 발생 → 플러그인 라우터 반응
      const target = hash ? '#' + hash : '';
      if (window.location.hash !== target) {
        window.location.hash = target;
      } else {
        // 동일 해시 재클릭: 강제로 알린다
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      }
    } else {
      // 다른 페이지: 라우터로 이동(플러그인 마운트). 마운트 시 해시를 읽는다.
      this.router.navigateByUrl(path + (hash ? '#' + hash : ''));
    }
  }
}
