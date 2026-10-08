import { Directive, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { OcScreen, screenById } from './oc-catalog';
import { OcGatewayService } from './oc-gateway.service';
import { OcAction, OcLoad } from './oc-ui';

/** 네이티브 OpenClaw 화면 공통: 화면 정의(route data.screen), 게이트웨이 클라이언트, 요청·변경 헬퍼. */
@Directive()
export abstract class OcPage {
  readonly gw = inject(OcGatewayService);
  readonly route = inject(ActivatedRoute);
  readonly screen: OcScreen = screenById(String(this.route.snapshot.data['screen'] ?? '')) ?? screenById('screens')!;
  readonly act = new OcAction(this.gw);
  protected load<T>(fn: () => Promise<T>): OcLoad<T> { return new OcLoad<T>(this.gw, fn); }
  /** 실패해도 화면 전체를 막지 않도록 null로 */
  protected soft<T>(method: string, params: unknown = {}): Promise<T | null> {
    return this.gw.can(method) ? this.gw.request<T>(method, params).catch(() => null) : Promise.resolve(null);
  }
  confirm(text: string): boolean { return typeof window === 'undefined' ? true : window.confirm(text); }
}
