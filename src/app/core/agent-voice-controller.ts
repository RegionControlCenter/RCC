/** Browser voice I/O. Never starts a microphone without an explicit UI action. */
export interface VoiceResult { isFinal: boolean; 0: { transcript: string } }
export interface RecognitionLike {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onresult: ((event: { resultIndex: number; results: ArrayLike<VoiceResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart?: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
export interface VoiceState { phase: 'idle' | 'starting' | 'listening' | 'reconnecting' | 'finishing' | 'speaking' | 'error'; interim: string; error: string }
export interface VoiceEnvironment {
  secure: boolean;
  recognition?: () => RecognitionLike;
  speak?: (text: string, complete: () => void, failed: () => void) => void;
  cancelSpeech?: () => void;
  setTimer?: (fn: () => void, delay: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}
const EMPTY: VoiceState = { phase: 'idle', interim: '', error: '' };
export const VOICE_MAX_CHARS = 8000;
export const VOICE_MAX_SPEECH = 3000;
export function appendDictation(draft: string, transcript: string): string {
  const extra = transcript.trim();
  if (!extra) return draft;
  return [draft.trimEnd(), extra].filter(Boolean).join(' ').slice(0, VOICE_MAX_CHARS);
}
export function spokenReply(text: string): string {
  return text.replace(/```[\s\S]*?(?:```|$)/g, ' 코드 내용은 화면에서 확인해 주세요. ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' 링크 ').replace(/[#*_`>|]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, VOICE_MAX_SPEECH);
}
export class AgentVoiceController {
  private generation = 0;
  private recognition: RecognitionLike | null = null;
  private state: VoiceState = { ...EMPTY };
  private active = false;
  private continuous = false;
  private deliver: (text: string) => void = () => {};
  private retries = 0;
  private networkErrors = 0;
  private retryTimer: unknown = null;
  private listenTimer: unknown = null;
  private endTimer: unknown = null;
  private env: VoiceEnvironment;
  private change: (state: VoiceState) => void;
  constructor(env: VoiceEnvironment, change: (state: VoiceState) => void) { this.env = env; this.change = change; }
  get canRecognize(): boolean { return this.env.secure && !!this.env.recognition; }
  get canSpeak(): boolean { return !!this.env.speak; }
  private emit(update: Partial<VoiceState>): void { this.state = { ...this.state, ...update }; this.change({ ...this.state }); }
  private later(fn: () => void, delay: number): unknown { return this.env.setTimer ? this.env.setTimer(fn, delay) : setTimeout(fn, delay); }
  private clear(timer: unknown): void {
    if (timer === null) return;
    if (this.env.clearTimer) this.env.clearTimer(timer);
    else clearTimeout(timer as ReturnType<typeof setTimeout>);
  }
  private clearCycleTimers(): void {
    this.clear(this.listenTimer); this.clear(this.endTimer);
    this.listenTimer = this.endTimer = null;
  }
  private current(rec: RecognitionLike, epoch: number): boolean { return epoch === this.generation && this.recognition === rec; }
  start(deliver: (text: string) => void, options: { continuous?: boolean } = {}): void {
    this.cancel();
    if (!this.env.secure) { this.emit({ phase: 'error', error: '마이크는 보안 연결에서 사용할 수 있습니다.' }); return; }
    if (!this.env.recognition) { this.emit({ phase: 'error', error: '이 브라우저는 음성 인식을 지원하지 않습니다. Chrome 또는 Edge에서 사용해 주세요.' }); return; }
    this.deliver = deliver; this.continuous = options.continuous === true;
    this.active = true; this.retries = this.networkErrors = 0;
    this.begin(this.generation);
  }
  private fail(message: string): void {
    this.active = false; this.generation++;
    this.clear(this.retryTimer); this.retryTimer = null; this.clearCycleTimers();
    const rec = this.recognition; this.recognition = null;
    try { rec?.abort(); } catch { /* already ended */ }
    this.emit({ phase: 'error', interim: '', error: message });
  }
  private begin(epoch: number): void {
    if (!this.active || epoch !== this.generation || this.recognition) return;
    this.retryTimer = null;
    let rec: RecognitionLike;
    try { rec = this.env.recognition!(); }
    catch { this.fail('마이크를 준비하지 못했습니다. 사용 권한을 확인해 주세요.'); return; }
    this.recognition = rec;
    rec.lang = 'ko-KR'; rec.interimResults = true; rec.continuous = this.continuous; rec.maxAlternatives = 1;
    let accepting = true;
    const finalized = new Set<number>();
    rec.onstart = () => {
      if (!this.current(rec, epoch) || !this.active || !accepting || this.state.phase !== 'starting') return;
      this.emit({ phase: 'listening', interim: '', error: '' });
      // Rotate the browser session, not the user's explicitly enabled input mode.
      this.clear(this.listenTimer);
      this.listenTimer = this.later(() => {
        this.listenTimer = null;
        if (!this.current(rec, epoch)) return;
        this.emit({ phase: 'reconnecting', interim: '' });
        this.endRecognition(rec, epoch);
      }, 60000);
    };
    rec.onresult = event => {
      if (!this.current(rec, epoch) || !accepting) return;
      const final: string[] = []; let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) {
          if (!finalized.has(i)) { finalized.add(i); final.push(result[0].transcript); }
        } else interim += result[0].transcript;
      }
      this.emit({ interim: interim.slice(0, VOICE_MAX_CHARS) });
      const text = final.join(' ').trim().slice(0, VOICE_MAX_CHARS);
      if (!text) return;
      this.retries = this.networkErrors = 0;
      if (!this.continuous) {
        accepting = false; this.active = false; this.generation++;
        this.recognition = null; this.clearCycleTimers();
        try { rec.abort(); } catch { /* already ended */ }
        this.emit({ ...EMPTY });
      }
      this.deliver(text);
    };
    rec.onerror = event => {
      if (!this.current(rec, epoch) || !accepting) return;
      const transient = ['no-speech', 'aborted', 'network'].includes(event.error);
      if (event.error === 'network') this.networkErrors++;
      if (this.active && transient && this.networkErrors < 3) {
        accepting = false;
        this.emit({ phase: 'reconnecting', interim: '', error: '' });
        this.endRecognition(rec, epoch, true);
        return;
      }
      const errors: Record<string, string> = {
        'not-allowed': '브라우저의 마이크 사용 권한을 허용해 주세요.',
        'service-not-allowed': '브라우저의 음성 인식 사용을 허용해 주세요.',
        'audio-capture': '사용할 수 있는 마이크가 없습니다.',
        'no-speech': '말소리를 듣지 못했습니다. 마이크를 눌러 다시 말해 주세요.',
        network: '음성 인식 서비스에 연결하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.',
        'language-not-supported': '이 브라우저의 한국어 음성 인식을 사용할 수 없습니다.',
      };
      this.fail(errors[event.error] || '음성을 인식하지 못했습니다. 다시 시도해 주세요.');
    };
    rec.onend = () => this.ended(rec, epoch);
    this.emit({ phase: 'starting', interim: '', error: '' });
    try { rec.start(); }
    catch { this.fail('마이크를 시작하지 못했습니다. 사용 권한을 확인해 주세요.'); }
  }
  private endRecognition(rec: RecognitionLike, epoch: number, abort = false): void {
    this.clear(this.listenTimer); this.listenTimer = null;
    try { if (abort) rec.abort(); else rec.stop(); }
    catch { this.ended(rec, epoch); }
    // Browsers occasionally omit the terminal event. Abort before retiring that cycle.
    if (!this.current(rec, epoch)) return;
    this.clear(this.endTimer);
    this.endTimer = this.later(() => {
      this.endTimer = null;
      if (!this.current(rec, epoch)) return;
      try { rec.abort(); } catch { /* already ended */ }
      this.ended(rec, epoch);
    }, 1500);
  }
  private ended(rec: RecognitionLike, epoch: number): void {
    if (!this.current(rec, epoch)) return;
    this.recognition = null; this.clearCycleTimers();
    if (!this.active) { this.emit({ ...EMPTY }); return; }
    this.emit({ phase: 'reconnecting', interim: '', error: '' });
    const delay = Math.min(250 * 2 ** Math.min(this.retries++, 4), 4000);
    this.retryTimer = this.later(() => this.begin(epoch), delay);
  }
  finish(): void {
    this.active = false; this.clear(this.retryTimer); this.retryTimer = null;
    const rec = this.recognition;
    if (!rec) { this.emit({ ...EMPTY }); return; }
    this.emit({ phase: 'finishing' });
    this.endRecognition(rec, this.generation);
  }
  speak(text: string, complete?: () => void): void {
    this.cancel();
    const body = spokenReply(text);
    if (!body || !this.env.speak) { complete?.(); return; }
    const epoch = this.generation; this.emit({ phase: 'speaking', error: '' });
    const settle = (failed = false) => {
      if (epoch !== this.generation) return;
      this.generation++;
      // Playback failure must not terminate an explicitly enabled listening conversation.
      this.emit({ ...EMPTY, error: failed ? '답변을 읽지 못했습니다. 화면의 답변을 확인해 주세요.' : '' });
      complete?.();
    };
    try { this.env.speak(body, () => settle(), () => settle(true)); } catch { settle(true); }
  }
  cancel(): void {
    this.active = false; this.generation++;
    this.clear(this.retryTimer); this.retryTimer = null; this.clearCycleTimers();
    const rec = this.recognition; this.recognition = null;
    try { rec?.abort(); } catch { /* already ended */ }
    try { this.env.cancelSpeech?.(); } catch { /* unavailable browser engine */ }
    this.emit({ ...EMPTY });
  }
}
