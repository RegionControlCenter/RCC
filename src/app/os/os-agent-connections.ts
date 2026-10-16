import { Component, ChangeDetectionStrategy, effect, inject, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgentService, AgentTelegramView } from '../core/agent.service';
import { AuthService } from '../core/auth.service';
import { AuthStepUpService } from '../core/auth-step-up.service';
import { KstDateTimePipe } from '../core/kst-date-time.pipe';

@Component({
  selector:'os-agent-connections',imports:[FormsModule,KstDateTimePipe],changeDetection:ChangeDetectionStrategy.Eager,
  template:`
    <section class="connections" aria-labelledby="rcc22-connections-title">
      <header><h3 id="rcc22-connections-title">폴 (Pol) · Telegram 연결</h3><button type="button" (click)="load()" [disabled]="busy()">새로고침</button></header>
      <p>기존 주피터 대화와 별개인 폴 전용 봇입니다. 내 RCC 계정의 권한과 대화 기록을 사용합니다.</p>
      @if(error()) { <p class="error" role="alert">{{error()}}</p> }
      @if(view();as v) {
        @if(v.configured) {
          <p><strong>{{'@'+v.botUsername}}</strong> · {{workerLabel(v.lastSeenAt)}}</p>
          @if(v.lastSeenAt) {<small>연결 처리기 보고 {{v.lastSeenAt|kstDateTime}}</small>}
          @if(v.binding;as b) {
            <p class="connected">내 Telegram 사용자 {{b.senderId}} 연결됨</p>
            <button type="button" (click)="unlink()" [disabled]="busy()">내 계정 연결 해제</button>
          } @else {
            <ol><li>연결 시작을 누른 뒤 Telegram에서 봇의 시작 버튼을 누르세요.</li><li>이 화면으로 돌아와 식별자를 확인한 뒤 연결을 확정하세요.</li></ol>
            <button type="button" (click)="link()" [disabled]="busy()">내 Telegram 연결 시작</button>
            @if(linkUrl()) {<p><a [href]="linkUrl()" target="_blank" rel="noopener noreferrer">Telegram에서 폴 시작하기 ↗</a><small>10분 이내에 사용 · 주소를 공유하지 마세요.</small></p>}
            @if(v.pending?.senderId) {
              <div class="confirm"><p>연결을 요청한 Telegram 사용자: <strong>{{v.pending!.senderId}}</strong></p>
              <p>본인의 식별자가 맞을 때만 확정하세요.</p>
              <button type="button" (click)="confirm()" [disabled]="busy()">이 계정으로 연결 확정</button></div>
            }
          }
        } @else {<p>폴 전용 Telegram 봇이 아직 설정되지 않았습니다.</p>}
        <p class="help">연결 후 한국어 음성 메시지를 보내면 글과 음성으로 답합니다. 2분 이내의 음성을 지원합니다. 변경 승인·추가 인증은 RCC 화면에서 진행합니다.</p>
        @if(v.canAdmin) {
          <details><summary>관리자 · 전용 봇 설정</summary>
            <p>BotFather에서 만든 폴 전용 봇을 사용하세요. 이미 다른 웹훅에서 사용 중인 봇은 바꾸지 않습니다.</p>
            <form (ngSubmit)="configure()" autocomplete="off">
              <label>전용 봇 토큰<input type="password" name="rcc22-bot-token" [(ngModel)]="botToken" autocomplete="new-password" maxlength="130" [disabled]="busy()" /></label>
              <label>허용할 Telegram 사용자 식별자<input name="rcc22-senders" [(ngModel)]="senderIds" inputmode="numeric" placeholder="숫자 식별자 · 여러 개는 쉼표로 구분" maxlength="220" [disabled]="busy()" /></label>
              <small>토큰은 보호 저장소에 저장되며 다시 표시하지 않습니다. 봇·토큰·허용 목록을 변경하면 기존 계정 연결을 해제합니다.</small>
              <button type="submit" [disabled]="busy()||!botToken.trim()||!senderIds.trim()">전용 봇 확인·저장</button>
            </form>
          </details>
        }
      }
    </section>
  `,
  styles:[`
    :host{display:block;flex:0 1 auto;min-height:0;overflow:auto;border-bottom:1px solid var(--os-hairline)}
    .connections{padding:.65rem .85rem;font-size:.75rem;background:var(--os-surface-1)}
    header{display:flex;align-items:center;justify-content:space-between;gap:.4rem}h3{font-size:.85rem;margin:0}p{margin:.4rem 0;line-height:1.5}
    button{border:1px solid var(--os-hairline);border-radius:5px;padding:.25rem .4rem;background:var(--os-canvas);color:var(--os-ink);font:inherit;cursor:pointer}
    button:disabled{opacity:.55;cursor:not-allowed}button:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--os-accent);outline-offset:2px}
    label{display:block;margin:.45rem 0}input{display:block;width:100%;padding:.3rem;border:1px solid var(--os-hairline);font:inherit;background:var(--os-canvas);color:var(--os-ink)}
    small,.help{display:block;color:var(--os-ink-muted);font-size:.68rem}ol{padding-left:1.1rem}summary{cursor:pointer;padding:.3rem 0}.error{color:#b02b2b}.connected{color:#087f6a}.confirm{border:1px solid var(--os-accent);padding:.4rem;margin:.4rem 0}
  `],
})
export class OsAgentConnections implements OnDestroy {
  private readonly agent=inject(AgentService);
  private readonly auth=inject(AuthService);
  private readonly stepUp=inject(AuthStepUpService);
  readonly view=signal<AgentTelegramView|null>(null);
  readonly busy=signal(false); readonly error=signal('');readonly linkUrl=signal('');
  botToken='';senderIds='';private epoch=0;private destroyed=false;
  private timer:ReturnType<typeof setInterval>;
  constructor(){
    effect(()=>{this.auth.subject();this.epoch++;this.busy.set(false);this.botToken='';this.senderIds='';this.view.set(null);this.linkUrl.set('');this.stepUp.cancel(this);void this.load();});
    this.timer=setInterval(()=>{if(!this.busy()&&!document.hidden)void this.load();},5000);
  }
  workerLabel(at:string|null):string {return at&&Date.now()-Date.parse(at)<120000?'연결 처리기 응답 수신':'연결 처리기 응답 대기';}
  async load():Promise<void>{const epoch=this.epoch;try{const v=await this.agent.telegram();if(!this.destroyed&&epoch===this.epoch){this.view.set(v);this.error.set('');}}catch(e){if(!this.destroyed&&epoch===this.epoch)this.error.set((e as Error).message);}}
  private async run(action:()=>Promise<unknown>,label:string):Promise<void>{
    if(this.busy())return;const epoch=this.epoch;this.busy.set(true);this.error.set('');
    try{await this.stepUp.withStepUp(action,label,this,()=>!this.destroyed&&epoch===this.epoch);if(!this.destroyed&&epoch===this.epoch)await this.load();}
    catch(e){if(!this.destroyed&&epoch===this.epoch)this.error.set((e as Error).message);}
    finally{if(!this.destroyed&&epoch===this.epoch)this.busy.set(false);}
  }
  configure():Promise<void>{const token=this.botToken.trim(),senders=this.senderIds.split(/[\s,]+/).filter(Boolean);return this.run(()=>this.agent.configureTelegram(token,senders),'폴 전용 Telegram 봇 설정').finally(()=>{this.botToken='';});}
  link():Promise<void>{const epoch=this.epoch;return this.run(async()=>{const result=await this.agent.linkTelegram();if(epoch===this.epoch&&!this.destroyed)this.linkUrl.set(result.url);},'내 Telegram 계정 연결');}
  confirm():Promise<void>{return this.run(async()=>{await this.agent.confirmTelegram();this.linkUrl.set('');},'Telegram 사용자 연결 확정');}
  unlink():Promise<void>{return this.run(async()=>{await this.agent.unlinkTelegram();this.linkUrl.set('');},'내 Telegram 계정 연결 해제');}
  ngOnDestroy():void{this.destroyed=true;this.epoch++;clearInterval(this.timer);this.stepUp.cancel(this);this.botToken='';this.linkUrl.set('');}
}
