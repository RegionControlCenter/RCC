import { Injectable, OnDestroy, signal } from '@angular/core';
import { AgentVoiceController, RecognitionLike, VoiceState } from './agent-voice-controller';

@Injectable({ providedIn: 'root' })
export class AgentVoiceService implements OnDestroy {
  readonly state = signal<VoiceState>({ phase: 'idle', interim: '', error: '' });
  readonly readReplies = signal(false);
  readonly conversation = signal(false);
  private readonly browser = window as unknown as { SpeechRecognition?: new () => RecognitionLike; webkitSpeechRecognition?: new () => RecognitionLike };
  private readonly Recognition = this.browser.SpeechRecognition || this.browser.webkitSpeechRecognition;
  private readonly controller = new AgentVoiceController({
    secure: window.isSecureContext,
    recognition: this.Recognition ? () => new this.Recognition!() : undefined,
    speak: 'speechSynthesis' in window ? (text, complete, failed) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'ko-KR'; utterance.rate = 1; utterance.pitch = 1;
      const voices = window.speechSynthesis.getVoices().filter(v => /^ko(?:-|_)/i.test(v.lang));
      const selected = voices.find(v => v.localService) || voices[0];
      if (selected) utterance.voice = selected;
      utterance.onend = complete; utterance.onerror = failed;
      window.speechSynthesis.speak(utterance);
    } : undefined,
    cancelSpeech: () => window.speechSynthesis?.cancel(),
  }, state => {
    this.state.set(state);
    if (state.phase === 'error') this.conversation.set(false);
    if (state.phase !== 'listening' && this.timer) { clearTimeout(this.timer); this.timer = null; }
  });
  private timer: ReturnType<typeof setTimeout> | null = null;
  readonly canRecognize = this.controller.canRecognize;
  readonly canSpeak = this.controller.canSpeak;
  private readonly hide = () => { if (document.hidden) this.stop(); };
  constructor() { document.addEventListener('visibilitychange', this.hide); }
  start(deliver: (text: string) => void): void {
    this.controller.start(deliver);
    if (this.state().phase === 'listening') this.timer = setTimeout(() => this.finish(), 60000);
  }
  finish(): void { this.controller.finish(); }
  speak(text: string, complete?: () => void): void { if(!document.hidden)this.controller.speak(text, complete); }
  pauseIO(): void { this.controller.cancel(); }
  stop(): void { this.conversation.set(false); this.controller.cancel(); }
  reset(): void { this.stop(); this.readReplies.set(false); }
  ngOnDestroy(): void { document.removeEventListener('visibilitychange', this.hide); this.reset(); }
}
