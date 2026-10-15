/** Browser voice I/O. Never starts a microphone without an explicit UI action. */
export interface VoiceResult { isFinal: boolean; 0: { transcript: string } }
export interface RecognitionLike {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onresult: ((event: { resultIndex: number; results: ArrayLike<VoiceResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
export interface VoiceState { phase: 'idle' | 'listening' | 'speaking' | 'error'; interim: string; error: string }
export interface VoiceEnvironment {
  secure: boolean;
  recognition?: () => RecognitionLike;
  speak?: (text: string, complete: () => void, failed: () => void) => void;
  cancelSpeech?: () => void;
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
  private env: VoiceEnvironment;
  private change: (state: VoiceState) => void;
  private generation = 0;
  private recognition: RecognitionLike | null = null;
  private state: VoiceState = { ...EMPTY };
  constructor(env: VoiceEnvironment, change: (state: VoiceState) => void) { this.env = env; this.change = change; }
  get canRecognize(): boolean { return this.env.secure && !!this.env.recognition; }
  get canSpeak(): boolean { return !!this.env.speak; }
  private emit(update: Partial<VoiceState>): void { this.state = { ...this.state, ...update }; this.change({ ...this.state }); }
  start(deliver: (text: string) => void): void {
    this.cancel();
    if (!this.env.secure) { this.emit({ phase: 'error', error: '마이크는 보안 연결에서 사용할 수 있습니다.' }); return; }
    if (!this.env.recognition) { this.emit({ phase: 'error', error: '이 브라우저는 음성 인식을 지원하지 않습니다. Chrome 또는 Edge에서 사용해 주세요.' }); return; }
    const epoch = this.generation;
    let rec: RecognitionLike;
    try { rec = this.env.recognition(); }
    catch { this.emit({ phase: 'error', error: '마이크를 준비하지 못했습니다. 사용 권한을 확인해 주세요.' }); return; }
    this.recognition = rec;
    rec.lang = 'ko-KR'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    let delivered = false;
    rec.onresult = event => {
      if (epoch !== this.generation || delivered) return;
      let final = '', interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) final += result[0].transcript;
        else interim += result[0].transcript;
      }
      this.emit({ interim: interim.slice(0, VOICE_MAX_CHARS) });
      if (final.trim()) {
        delivered = true;
        this.recognition = null; this.generation++;
        try { rec.abort(); } catch { /* already ended */ }
        this.emit({ ...EMPTY }); deliver(final.trim().slice(0, VOICE_MAX_CHARS));
      }
    };
    rec.onerror = event => {
      if (epoch !== this.generation || delivered || event.error === 'aborted') return;
      const errors: Record<string, string> = {
        'not-allowed': '브라우저의 마이크 사용 권한을 허용해 주세요.',
        'service-not-allowed': '브라우저의 음성 인식 사용을 허용해 주세요.',
        'audio-capture': '사용할 수 있는 마이크가 없습니다.',
        'no-speech': '말소리를 듣지 못했습니다. 마이크를 눌러 다시 말해 주세요.',
        network: '음성 인식 서비스에 연결하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.',
        'language-not-supported': '이 브라우저의 한국어 음성 인식을 사용할 수 없습니다.',
      };
      this.generation++; this.recognition = null;
      try { rec.abort(); } catch { /* already ended */ }
      this.emit({ phase: 'error', interim: '', error: errors[event.error] || '음성을 인식하지 못했습니다. 다시 시도해 주세요.' });
    };
    rec.onend = () => {
      if (epoch !== this.generation) return;
      this.recognition = null;
      if (this.state.phase === 'listening') this.emit({ phase: 'idle', interim: '' });
    };
    this.emit({ phase: 'listening', interim: '', error: '' });
    try { rec.start(); } catch { this.cancel(); this.emit({ phase: 'error', error: '마이크를 시작하지 못했습니다. 사용 권한을 확인해 주세요.' }); }
  }
  finish(): void { try { this.recognition?.stop(); } catch { this.cancel(); } }
  speak(text: string, complete?: () => void): void {
    this.cancel();
    const body = spokenReply(text);
    if (!body || !this.env.speak) return;
    const epoch = this.generation; this.emit({ phase: 'speaking', error: '' });
    const failed = () => {
      if (epoch !== this.generation) return;
      this.generation++;
      this.emit({ phase: 'error', error: '한국어 답변을 읽지 못했습니다. 화면의 답변을 확인해 주세요.' });
    };
    try { this.env.speak(body, () => {
      if (epoch !== this.generation) return;
      this.generation++;
      this.emit({ ...EMPTY }); complete?.();
    }, failed); } catch { failed(); }
  }
  cancel(): void {
    this.generation++;
    const rec = this.recognition; this.recognition = null;
    try { rec?.abort(); } catch { /* already ended */ }
    try { this.env.cancelSpeech?.(); } catch { /* unavailable browser engine */ }
    this.emit({ ...EMPTY });
  }
}
