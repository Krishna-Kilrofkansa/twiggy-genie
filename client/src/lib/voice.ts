interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
}

export function isVoiceInputSupported(): boolean {
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function startVoiceCapture(
  onTranscript: (text: string) => void,
  onEnd: () => void,
  onError?: (err: string) => void,
): () => void {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!Ctor) {
    onError?.('Voice input requires Chrome or Edge.');
    onEnd();
    return () => {};
  }
  const rec = new Ctor();
  rec.lang = 'en-IN';
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  rec.onresult = (ev) => {
    const transcript = ev.results?.[0]?.[0]?.transcript;
    if (transcript) onTranscript(transcript);
  };
  rec.onerror = (ev) => {
    onError?.(ev.error || 'Voice error');
    onEnd();
  };
  rec.onend = onEnd;
  rec.start();
  return () => rec.stop();
}

export function speakText(markdown: string): void {
  if (!('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const plain = markdown
      .replace(/[*_`>#]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 320);
    const utt = new SpeechSynthesisUtterance(plain);
    utt.lang = 'en-IN';
    utt.rate = 1.04;
    window.speechSynthesis.speak(utt);
  } catch {
    // ignore speech errors
  }
}
