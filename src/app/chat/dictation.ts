import { useEffect, useRef, useState } from "react";

export type SpeechEvent = { type: "text"; text: string } | { type: "level"; level: number } | { type: "ready" | "end" } | { type: "error"; code: string };
type Events = (event: SpeechEvent) => void;
interface Session { stop(): void; cancel(): void }
interface NativeBridge {
  start(id: string, lang: string): Promise<void>;
  stop(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
  subscribe(fn: (id: string, event: SpeechEvent) => void): () => void;
}
type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean;
  onstart: (() => void) | null; onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  processLocally?: boolean;
  start(track?: MediaStreamTrack): void; stop(): void; abort(): void;
};
type RecognitionConstructor = { new(): Recognition; available?(options: {langs: string[]; processLocally: boolean; quality?: string}): Promise<string> };
type SpeechWindow = Window & {
  SpeechRecognition?: RecognitionConstructor;
  webkitSpeechRecognition?: RecognitionConstructor;
  desktopDictation?: NativeBridge;
};
const win = () => window as SpeechWindow;
function nativeBridge() { return location.protocol === "bluecloud:" && location.host === "app" ? win().desktopDictation : undefined; }
export function nativeDictation() { return !!nativeBridge(); }
export function startSpeech(lang: string, emit: Events): Session {
  const bridge = nativeBridge();
  if (bridge) {
    const id = crypto.randomUUID();
    let closed = false;
    const unsubscribe = bridge.subscribe((eventId, event) => {
      if (!closed && eventId === id) emit(event);
    });
    void bridge.start(id, lang).catch(() => { if (!closed) emit({ type: "error", code: "unavailable" }); });
    return {
      stop: () => { if (!closed) void bridge.stop(id).catch(() => emit({ type: "end" })); },
      cancel: () => { if (closed) return; closed = true; unsubscribe(); void bridge.cancel(id).catch(() => {}); },
    };
  }
  const Constructor = win().SpeechRecognition ?? win().webkitSpeechRecognition;
  if (!Constructor || !navigator.mediaDevices?.getUserMedia) {
    queueMicrotask(() => emit({ type: "error", code: "unavailable" }));
    return { stop() {}, cancel() {} };
  }
  const recognition = new Constructor();
  recognition.lang = lang;
  recognition.continuous = true;
  recognition.interimResults = true;
  let closed = false, started = false, stopping = false, heardText = false;
  let stream: MediaStream | undefined, audio: AudioContext | undefined, timer: number | undefined;
  function release() {
    if (timer !== undefined) window.clearInterval(timer);
    stream?.getTracks().forEach(track => track.stop());
    if (audio && audio.state !== "closed") void audio.close().catch(() => {});
    stream = undefined; audio = undefined;
  }
  function finish(event: SpeechEvent) {
    if (closed) return;
    release();
    emit(event);
  }
  recognition.onstart = () => { if (!closed) emit({ type: "ready" }); };
  recognition.onresult = e => {
    if (closed) return;
    const text = Array.from(e.results).map(result => result[0]?.transcript ?? "").join("");
    if (text.trim()) heardText = true;
    emit({ type: "text", text });
  };
  recognition.onerror = e => {
    if (!closed && !stopping) finish({ type: "error", code: e.error });
  };
  recognition.onend = () => finish(!stopping && !heardText ? { type: "error", code: "no-speech" } : { type: "end" });
  // Use the same authorised audio track for recognition and the RMS meter.
  // The application does not store audio; the browser may use its own speech service.
  void navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then(async mic => {
    if (closed || stopping) { mic.getTracks().forEach(track => track.stop()); return; }
    stream = mic;
    try {
      audio = new AudioContext();
      const analyser = audio.createAnalyser();
      analyser.fftSize = 512;
      audio.createMediaStreamSource(mic).connect(analyser);
      void audio.resume().catch(() => {});
      const samples = new Float32Array(analyser.fftSize);
      timer = window.setInterval(() => {
        if (closed || stopping) return;
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
        emit({ type: "level", level: Math.min(1, rms * 5) });
      }, 55);
    } catch { /* Recognition may still work; leave a neutral meter. */ }
    try {
      // Prefer the browser's already-installed local recognizer; never silently download a language pack.
      if (Constructor.available && "processLocally" in recognition) {
        try {
          const status = await Constructor.available({ langs: [lang], processLocally: true, quality: "dictation" });
          if (status === "available") recognition.processLocally = true;
        } catch {}
      }
      if (closed || stopping) return;
      const track = mic.getAudioTracks?.()[0];
      try { recognition.start(track); }
      catch (error) {
        if (error instanceof TypeError && track) recognition.start();
        else throw error;
      }
      started = true;
    } catch { finish({ type: "error", code: "unavailable" }); }
  }).catch(error => finish({ type: "error", code: error?.name === "NotAllowedError" || error?.name === "SecurityError" ? "not-allowed" : "audio-capture" }));
  return {
    stop() {
      if (closed || stopping) return;
      stopping = true;
      if (timer !== undefined) window.clearInterval(timer);
      if (started) { try { recognition.stop(); } catch { finish({ type: "end" }); } }
      else finish({ type: "end" });
    },
    cancel() {
      if (closed) return;
      closed = true;
      release();
      recognition.onresult = recognition.onend = recognition.onerror = recognition.onstart = null;
      if (started) try { recognition.abort(); } catch {}
    },
  };
}

type Options = { draftId: number | null | undefined; lang: string; onText(text: string): void; onCancel(): void; onError(code: string): void };
type ActiveDictation = { id: Options["draftId"]; engine?: Session; timer?: number; loadingTimer?: number; finishing?: boolean };
export function useDictation(options: Options) {
  const latest = useRef(options); latest.current = options;
  const [active, setActive] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [levels, setLevels] = useState<number[]>([]);
  const ref = useRef<ActiveDictation | null>(null);
  function close(update = true) {
    const current = ref.current;
    ref.current = null;
    if (current?.timer !== undefined) window.clearTimeout(current.timer);
    if (current?.loadingTimer !== undefined) window.clearTimeout(current.loadingTimer);
    current?.engine?.cancel();
    if (update) { setActive(false); setFinishing(false); setLoading(false); setLevels([]); }
  }
  useEffect(() => { close(); return () => close(false); }, [options.draftId]);
  function start() {
    if (ref.current) return;
    const current: ActiveDictation = { id: latest.current.draftId };
    ref.current = current;
    setActive(true); setFinishing(false); setLoading(false); setLevels([]);
    const receive = (event: SpeechEvent) => {
      if (ref.current !== current || latest.current.draftId !== current.id) return;
      if (event.type === "text") latest.current.onText(event.text);
      else if (event.type === "level" && !current.finishing) setLevels(prev => [...prev.slice(-1023), event.level]);
      else if (event.type === "error") { close(); latest.current.onError(event.code); }
      else if (event.type === "end") close();
    };
    try { current.engine = startSpeech(latest.current.lang, receive); }
    catch { receive({ type: "error", code: "unavailable" }); }
  }
  function finish() {
    const current = ref.current;
    if (!current || current.finishing) return;
    current.finishing = true;
    setFinishing(true);
    current.loadingTimer = window.setTimeout(() => { if (ref.current === current) setLoading(true); }, 180);
    current.timer = window.setTimeout(() => { if (ref.current === current) close(); }, 6000);
    current.engine?.stop();
  }
  function cancel() {
    if (!ref.current) return;
    close();
    latest.current.onCancel();
  }
  return { active, levels, finishing, loading, start, finish, cancel, commit: () => close() };
}
