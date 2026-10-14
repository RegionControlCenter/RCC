import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { ClarityModule } from '@clr/angular';
import { AuthService } from '../../../core/auth.service';
import { ClusterContextService } from './cluster-context.service';
import { K8sService } from './k8s.service';
import { errText } from '../shared/k8s-error';

/** Native reviewed change request. Approval stays in the existing change center. */
@Component({
  selector: 'app-cluster-change', standalone: true,
  imports: [CommonModule, FormsModule, ClarityModule],
  styles: [':host ::ng-deep .clr-accordion-panel-open > .clr-accordion-content-region { height: auto !important; max-height: none !important; }'],
  template: `
    <clr-accordion style="margin-bottom: 1rem" *ngIf="profile()?.writerConfigured">
      <clr-accordion-panel>
        <clr-accordion-title>선택한 클러스터 변경 요청</clr-accordion-title>
        <clr-accordion-content>
          <p>대상: <strong>{{ profile()?.displayName }}</strong>. 검토 후 변경 통제에서 승인하면 적용 결과를 확인할 수 있습니다.</p>
          <p><a href="/manage/change-control">승인·실행 결과</a> · <a href="/agent/activity">내 변경 제안</a> · <a href="/cc/cc1/hosts">Linux 호스트 상태</a></p>
          <form clrForm (ngSubmit)="review()">
            <clr-select-container><label>작업</label><select clrSelect name="operation" [(ngModel)]="operation" [disabled]="busy() || !!reviewed()">
              <option value="restart">Deployment 재시작</option><option value="scale">Deployment 규모 조절</option><option value="set-image">Deployment 이미지 변경</option>
            </select></clr-select-container>
            <clr-select-container><label>네임스페이스</label><select clrSelect name="namespace" [(ngModel)]="namespace" [disabled]="busy() || !!reviewed()">
              <option *ngFor="let ns of profile()?.writeNamespaces" [value]="ns">{{ ns }}</option>
            </select></clr-select-container>
            <clr-input-container><label>Deployment 이름</label><input clrInput name="name" [(ngModel)]="name" required maxlength="63" [disabled]="busy() || !!reviewed()" /></clr-input-container>
            <clr-input-container *ngIf="operation === 'scale'"><label>복제본 수</label><input clrInput name="replicas" type="number" [(ngModel)]="replicas" min="0" max="50" required [disabled]="busy() || !!reviewed()" /></clr-input-container>
            <clr-input-container *ngIf="operation === 'set-image'"><label>컨테이너 이름</label><input clrInput name="container" [(ngModel)]="container" required maxlength="63" [disabled]="busy() || !!reviewed()" /></clr-input-container>
            <clr-input-container *ngIf="operation === 'set-image'"><label>새 이미지</label><input clrInput name="image" [(ngModel)]="image" required maxlength="512" [disabled]="busy() || !!reviewed()" /></clr-input-container>
            <clr-textarea-container><label>변경 사유</label><textarea clrTextarea name="reason" [(ngModel)]="reason" minlength="8" maxlength="500" required [disabled]="busy() || !!reviewed()"></textarea></clr-textarea-container>
            <button class="btn btn-outline" type="submit" [disabled]="busy() || !!reviewed() || !name || reason.trim().length < 8">현재 상태 검토</button>
          </form>
          <div class="alert alert-warning" *ngIf="reviewed() as r"><div class="alert-items"><div class="alert-item"><span class="alert-text">
            {{ r.clusterId.toUpperCase() }} / {{ r.namespace }} / {{ r.name }} · {{ operation }} · 검토 세대 {{ r.expectedGeneration }}.
            {{ operation === 'scale' && replicas === 0 ? '복제본 0은 서비스가 중단되는 변경입니다.' : '적용 시 기존 파드가 교체되거나 서비스 규모가 달라질 수 있습니다.' }}
          </span></div></div></div>
          <button class="btn btn-primary" *ngIf="reviewed() && !result() && !uncertain()" [disabled]="busy()" (click)="submit()">승인 요청 제출</button>
          <button class="btn btn-link" *ngIf="reviewed() && !busy() && !uncertain()" (click)="reset()">새로 검토</button>
          <p role="status" *ngIf="result() as r">승인 대기 · 요청 {{ r.requestId }}. 아직 적용되지 않았습니다. <a [href]="'/manage/change-control?requestId=' + r.requestId">승인·적용 확인</a></p>
          <p class="alert alert-danger" role="alert" *ngIf="error()">{{ error() }}</p>
          <p *ngIf="uncertain()">요청 {{ requestId }}의 기존 기록을 확인해야 합니다. 같은 변경을 새 요청으로 반복하지 마십시오. <a href="/manage/change-control">변경 통제 열기</a></p>
        </clr-accordion-content>
      </clr-accordion-panel>
    </clr-accordion>
  `,
})
export class ClusterChangeComponent {
  private context = inject(ClusterContextService);
  private k8s = inject(K8sService);
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly reviewed = signal<any>(null);
  readonly result = signal<any>(null);
  readonly uncertain = signal(false);
  operation = 'restart'; namespace = 'polyon-rcc-change'; name = ''; reason = '';
  replicas = 1; container = ''; image = ''; requestId = '';
  profile() { return this.context.clusters().find(c => c.id === this.context.selected()); }
  review(): void {
    const target = this.profile();
    if (!target?.clusterUid || !target.writeNamespaces.includes(this.namespace) || !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(this.name)) { this.error.set('등록된 대상과 올바른 Deployment 이름을 선택하십시오.'); return; }
    this.busy.set(true); this.error.set('');
    this.k8s.get<any>(`/apis/apps/v1/namespaces/${this.namespace}/deployments/${this.name}`).subscribe({
      next: live => {
        this.busy.set(false);
        if (this.context.selected() !== target.id) { this.error.set('관리 대상이 바뀌었습니다. 다시 검토하십시오.'); return; }
        if (live.spec?.paused || !live.metadata?.uid || !Number.isSafeInteger(live.metadata?.generation)) { this.error.set('현재 Deployment는 변경할 수 없습니다.'); return; }
        if (this.operation === 'restart' && (live.spec?.replicas ?? 1) === 0) { this.error.set('복제본이 0인 Deployment는 재시작할 수 없습니다.'); return; }
        if (this.operation === 'set-image' && !live.spec?.template?.spec?.containers?.some((c: any) => c.name === this.container)) { this.error.set('해당 컨테이너가 없습니다.'); return; }
        this.requestId = crypto.randomUUID();
        this.reviewed.set({ clusterId: target.id, expectedClusterUid: target.clusterUid, title: target.id.toUpperCase() + ' ' + this.operation + ' ' + this.name,
          reason: this.reason, operation: this.operation, kind: 'Deployment', namespace: this.namespace, name: this.name,
          expectedUid: live.metadata.uid, expectedGeneration: live.metadata.generation,
          ...(this.operation === 'scale' ? { replicas: Number(this.replicas) } : {}),
          ...(this.operation === 'set-image' ? { container: this.container, image: this.image } : {}),
        });
      }, error: e => { this.busy.set(false); this.error.set(errText(e)); },
    });
  }
  submit(): void {
    const value = this.reviewed();
    if (!value || value.clusterId !== this.context.selected() || this.uncertain() || this.result()) return;
    this.busy.set(true); this.error.set('');
    const token = this.auth.token();
    this.http.post<any>('/api/os-shell/commands', { command: 'polyon.changes.propose', requestId: this.requestId, arguments: value }, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }).subscribe({
      next: value => { this.busy.set(false); this.result.set(value.data?.proposal); },
      error: e => { this.busy.set(false); this.error.set(errText(e)); if (e.error?.sideEffect === 'unknown' || e.status === 0 || e.status >= 500) this.uncertain.set(true); },
    });
  }
  reset(): void { this.reviewed.set(null); this.result.set(null); this.error.set(''); this.requestId = ''; }
}
