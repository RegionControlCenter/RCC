import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';

@Component({
  selector: 'polyon-rcc-overview',
  imports: [RouterLink, ClarityModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="rcc-overview">
      <section class="hero">
        <p class="eyebrow">PolyON Region Control Center</p>
        <h1>중앙 운영 관리</h1>
        <p>등록된 클러스터와 Linux 인스턴스의 상태를 한곳에서 확인하고, 대상을 지정하여 승인된 변경을 관리합니다.</p>
      </section>

      <section aria-labelledby="control-centers-title">
        <h2 id="control-centers-title">클러스터·인스턴스 관리</h2>
        <div class="cards">
          <article class="card">
            <div class="card-block">
              <div class="card-title-row">
                <h3>중앙 관리</h3>
                <span class="label">대상별 조회·제어</span>
              </div>
              <p>CC1·SP1·CC2 등 등록된 대상을 선택하여 Kubernetes와 Linux 호스트의 현재 상태를 확인합니다.</p>
              <div class="card-actions">
                <a class="btn btn-sm btn-primary" routerLink="/cc/kubernetes">Kubernetes</a>
                <a class="btn btn-sm btn-outline" routerLink="/cc/hosts">Linux 호스트</a>
              </div>
            </div>
          </article>

        </div>
      </section>

      <section class="contracts" aria-labelledby="contracts-title">
        <h2 id="contracts-title">운영 계약</h2>
        <ul>
          <li>사용자와 권한의 기준은 Supabase입니다.</li>
          <li>지원되는 변경은 대상 확인 → 제안 → 추가 인증·승인 → 적용 → 결과 확인 순서로 처리합니다.</li>
          <li>조회·승인·실행 결과는 선택한 클러스터의 고유 식별자에 연결됩니다.</li>
          <li>민감 정보 조회와 임의 명령 실행은 허용하지 않으며, 호스트 운영체제 변경은 별도 정책을 따릅니다.</li>
        </ul>
      </section>
    </div>
  `,
  styles: [`
    .rcc-overview { margin: -1.5rem; min-height: calc(100% + 3rem); padding: 2rem; background: var(--os-overview-bg); }
    .hero { max-width: 64rem; padding: 1.25rem 0 2.25rem; }
    .eyebrow { margin: 0 0 .5rem; color: var(--os-accent); font-size: .72rem; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; }
    h1 { margin: 0; color: var(--os-ink); font-size: clamp(2rem, 4vw, 3.4rem); font-weight: 300; letter-spacing: -.03em; }
    .hero p:last-child { max-width: 48rem; color: var(--os-ink-muted); font-size: 1rem; }
    h2 { margin: 1.5rem 0 .75rem; color: var(--os-ink); font-size: 1rem; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr)); gap: 1rem; max-width: 64rem; }
    .card { margin: 0; }
    .card-title-row { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
    .card-title-row h3 { margin: 0; font-size: 1.15rem; }
    .card p { min-height: 2.8rem; color: var(--os-ink-muted); }
    .card-actions { display: flex; flex-wrap: wrap; gap: .5rem; }
    .is-disabled { opacity: .68; }
    .contracts { max-width: 64rem; margin-top: 2rem; padding: 1rem 1.25rem; border: 1px solid var(--os-hairline); background: #fff; }
    .contracts h2 { margin-top: 0; }
    .contracts ul { margin-bottom: 0; padding-left: 1.2rem; color: var(--os-ink-muted); }
    .contracts li + li { margin-top: .35rem; }
  `],
})
export class RccOverviewPage {}
