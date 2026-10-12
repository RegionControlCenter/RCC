import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AuthStepUpService } from '../core/auth-step-up.service';

@Component({
  selector: 'os-step-up-modal',
  imports: [FormsModule, RouterLink, ClarityModule],
  template: `
    <clr-modal [clrModalOpen]="step.open()" (clrModalOpenChange)="!$event && !step.busy() && step.cancel()" (keydown.escape)="!step.busy() && step.cancel(); $event.stopPropagation()" [clrModalClosable]="!step.busy()" [clrModalSize]="'sm'">
      <h3 class="modal-title">추가 인증</h3>
      <div class="modal-body" aria-label="추가 인증 입력">
        <p>{{ step.label() }}</p>
        @if (step.state() === 'loading') { <p>등록된 인증 앱을 확인하고 있습니다.</p> }
        @else if (step.state() === 'missing') { <p>이 계정에는 등록된 인증 앱이 없습니다.</p><a routerLink="/me" [queryParams]="{tab:'security'}" (click)="step.cancel()">내 정보 · 보안에서 인증 앱 등록</a> }
        @else if (step.state() === 'error') { <p role="alert">인증 앱을 확인하지 못했습니다.</p><button class="btn btn-outline" (click)="step.loadFactor()">다시 확인</button> }
        @else {
          <form id="oc-step-up-form" clrForm clrLayout="vertical" (ngSubmit)="step.verify()" autocomplete="off">
            <clr-input-container><label>인증 앱 6자리 코드</label><input clrInput name="step-up-code" [(ngModel)]="step.code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" [disabled]="step.busy()" required></clr-input-container>
          </form>
        }
        @if (step.error()) { <p role="alert">{{ step.error() }}</p> }
      </div>
      <div class="modal-footer"><button class="btn btn-outline" [disabled]="step.busy()" (click)="step.cancel()">취소</button><button class="btn btn-primary" type="submit" form="oc-step-up-form" [disabled]="step.busy() || step.state() !== 'ready' || !step.validCode()">{{ step.busy() ? '확인 중…' : '인증' }}</button></div>
    </clr-modal>
  `,
})
export class OsStepUpModal { readonly step = inject(AuthStepUpService); }
