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
type RecognitionResult = ArrayLike<{ transcript: string }> & { isFinal?: boolean };
type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean;
  onstart: (() => void) | null; onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onresult: ((e: { resultIndex?: number; results: ArrayLike<RecognitionResult> }) => void) | null;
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
  // The Web Speech engine can stall with continuous recognition or a supplied
  // MediaStreamTrack. Let each native microphone recognition segment finish and
  // restart automatically, while retaining the separately authorised meter stream.
  const RecognitionEngine = Constructor;
  let recognition: Recognition | undefined;
  let closed = false, stopping = false, processLocally = false;
  let history = "", segment = "", rapidEnds = 0, transientFailures = 0;
  let stream: MediaStream | undefined, audio: AudioContext | undefined, timer: number | undefined, restartTimer: number | undefined, boundaryTimer: number | undefined;
  function append(left: string, right: string) {
    if (!left || !right) return left + right;
    const separator = lang.startsWith("en") && !/\s$/.test(left) && !/^[\s.,!?;:'’)]/.test(right) ? " " : "";
    return left + separator + right;
  }
  function release() {
    if (timer !== undefined) window.clearInterval(timer);
    if (restartTimer !== undefined) window.clearTimeout(restartTimer);
    if (boundaryTimer !== undefined) window.clearTimeout(boundaryTimer);
    stream?.getTracks().forEach(track => track.stop());
    if (audio && audio.state !== "closed") void audio.close().catch(() => {});
    stream = undefined; audio = undefined;
  }
  function detach(engine: Recognition) {
    engine.onresult = engine.onend = engine.onerror = engine.onstart = null;
    if (recognition === engine) recognition = undefined;
  }
  function close() {
    if (closed) return;
    closed = true;
    release();
    if (recognition) {
      const engine = recognition;
      detach(engine);
      try { engine.abort(); } catch {}
    }
  }
  function finish(event: SpeechEvent) {
    if (closed) return;
    close();
    emit(event);
  }
  function listen() {
    if (closed || stopping || !stream) return;
    let engine: Recognition;
    try { engine = new RecognitionEngine(); } catch { finish({ type: "error", code: "unavailable" }); return; }
    recognition = engine;
    engine.lang = lang;
    engine.continuous = false;
    engine.interimResults = true;
    if (processLocally && "processLocally" in engine) engine.processLocally = true;
    const began = Date.now();
    // The browser result list contains immutable final entries plus mutable
    // interim entries. Retain finalized indices if an engine omits them from a
    // later event; never append every interim revision.
    const finalResults = new Map<number, string>();
    let boundaryError: string | undefined;
    engine.onstart = () => { if (!closed && recognition === engine) emit({ type: "ready" }); };
    engine.onresult = e => {
      if (closed || recognition !== engine) return;
      const results = Array.from(e.results);
      for (let index = Math.max(0, e.resultIndex ?? 0); index < results.length; index++) {
        const result = results[index];
        if (result.isFinal && !finalResults.has(index)) finalResults.set(index, result[0]?.transcript ?? "");
      }
      const lastFinal = Math.max(-1, ...finalResults.keys());
      const snapshot = Array.from({ length: Math.max(results.length, lastFinal + 1) }, (_, index) =>
        finalResults.get(index) ?? results[index]?.[0]?.transcript ?? "").join("");
      // An end event can be preceded by an empty/discarded interim list. Keep
      // the last non-empty snapshot rather than erasing the user's dictation.
      if (snapshot.trim()) {
        transientFailures = 0;
        segment = snapshot;
        emit({ type: "text", text: append(history, segment) });
      }
    };
    function segmentEnd(force = false) {
      if (closed || recognition !== engine) return;
      if (boundaryTimer !== undefined) { window.clearTimeout(boundaryTimer); boundaryTimer = undefined; }
      detach(engine);
      if (force) { try { engine.abort(); } catch {} }
      const heard = !!segment.trim();
      history = append(history, segment);
      segment = "";
      if (stopping) { finish({ type: "end" }); return; }
      rapidEnds = heard || Date.now() - began >= 750 ? 0 : rapidEnds + 1;
      // Silence is routine during a user-controlled recording. Keep listening
      // even when a browser reports no-speech quickly. A genuine service
      // failure is bounded and reported rather than closing silently.
      if (boundaryError === "network" || boundaryError === "aborted") {
        transientFailures++;
        if (transientFailures >= 4) { finish({ type: "error", code: boundaryError === "network" ? "network" : "recognition-failed" }); return; }
      } else if (!boundaryError && rapidEnds >= 3) {
        finish({ type: "error", code: "recognition-failed" });
        return;
      }
      restartTimer = window.setTimeout(listen, Math.min(2000, boundaryError === "network" ? 350 * 2 ** transientFailures : rapidEnds > 0 ? 400 : 100));
    }
    engine.onerror = e => {
      if (closed || recognition !== engine || stopping) return;
      if (["no-speech", "network", "aborted"].includes(e.error)) {
        boundaryError = e.error;
        // Some recognizers never emit end after a transient error.
        if (boundaryTimer === undefined) boundaryTimer = window.setTimeout(() => segmentEnd(true), 1200);
      } else finish({ type: "error", code: e.error });
    };
    engine.onend = () => segmentEnd();
    try {
      // The browser owns its speech capture. Passing the meter's MediaStreamTrack
      // can produce no-speech with Chromium's remote recognizer even when the
      // default microphone path successfully recognizes the same input.
      engine.start();
    } catch { finish({ type: "error", code: "unavailable" }); }
  }
  // The authorised meter stream measures waveform only. The browser speech
  // service captures the default microphone after site permission is granted.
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
    // Prefer the browser's already-installed local recognizer; never silently download a language pack.
    if (RecognitionEngine.available) {
      try {
        const status = await RecognitionEngine.available({ langs: [lang], processLocally: true, quality: "dictation" });
        processLocally = status === "available";
      } catch {}
    }
    if (!closed && !stopping) listen();
  }).catch(error => finish({ type: "error", code: error?.name === "NotAllowedError" || error?.name === "SecurityError" ? "not-allowed" : "audio-capture" }));
  return {
    stop() {
      if (closed || stopping) return;
      stopping = true;
      if (timer !== undefined) window.clearInterval(timer);
      if (restartTimer !== undefined) window.clearTimeout(restartTimer);
      if (recognition) { try { recognition.stop(); } catch { finish({ type: "end" }); } }
      else finish({ type: "end" });
    },
    cancel: close,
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
