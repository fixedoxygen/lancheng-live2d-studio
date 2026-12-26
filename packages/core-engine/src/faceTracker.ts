import { OneEuroFilterBank, clamp } from './math.ts';

export interface VisemeEvent {
  startMs: number;
  endMs: number;
  code: 'A' | 'I' | 'U' | 'E' | 'O' | 'M' | 'S' | 'Pau';
  open: number;
  form: number;
}

export interface TrackingReading {
  headX: number;
  headY: number;
  headZ: number;
  eyeOpenL: number;
  eyeOpenR: number;
  eyeBallX: number;
  eyeBallY: number;
  mouthOpen: number;
  mouthForm: number;
  browY: number;
}

export interface ExternalFaceTrackerProvider {
  readonly label: string;
  readonly isReady: boolean;
  detect(video: HTMLVideoElement, timestampMs: number): Partial<TrackingReading> | null;
  dispose(): void;
}

/**
 * Local, privacy-first Face & Microphone Tracking controller.
 * Uses MediaPipe Face Landmarker (ARKit 52) when provided, falling back seamlessly to
 * lightweight skin-centroid probing, plus One-Euro adaptive filtering & viseme lip-sync.
 */
export class LocalFaceAndVoiceTracker {
  private filterBank = new OneEuroFilterBank<keyof TrackingReading>(1.2, 0.3);
  private stream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private probeCanvas: HTMLCanvasElement | null = null;
  private probeCtx: CanvasRenderingContext2D | null = null;
  private prevCx = 0.5;
  private prevCy = 0.5;
  private externalFaceTracker: ExternalFaceTrackerProvider | null = null;

  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private micStream: MediaStream | null = null;
  private freqBuf: Uint8Array | null = null;

  private speechSpeaking = false;
  private speechPhase = 0;
  private speechTimer: ReturnType<typeof setTimeout> | null = null;
  private speechStartTimer: ReturnType<typeof setTimeout> | null = null;
  private speechReqSeq = 0;
  private speechAudioEl: HTMLAudioElement | null = null;
  private speechAudioUrl: string | null = null;
  private speechAudioCtx: AudioContext | null = null;
  private speechAnalyser: AnalyserNode | null = null;
  private speechFreqBuf: Uint8Array | null = null;
  private speechVisemes: VisemeEvent[] = [];
  private speechStatus = '就绪：支持本机离线中文语音与音素级 AIUEO 唇形同步';

  cameraActive = false;
  micActive = false;
  privacyMask = true;

  get isSpeaking(): boolean {
    return this.speechSpeaking;
  }

  get lastSpeechStatus(): string {
    return this.speechStatus;
  }

  get trackingEngineLabel(): string {
    return this.externalFaceTracker?.isReady ? this.externalFaceTracker.label : '本地质心回退';
  }

  setExternalFaceTracker(provider: ExternalFaceTrackerProvider | null): void {
    this.externalFaceTracker = provider;
  }

  async startCamera(videoTarget?: HTMLVideoElement): Promise<void> {
    if (this.cameraActive) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前浏览器不支持摄像头 API。');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 320, height: 240, facingMode: 'user' },
      audio: false,
    });
    this.stream = stream;
    const video = videoTarget ?? document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();
    this.videoEl = video;

    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 48;
    this.probeCanvas = c;
    this.probeCtx = c.getContext('2d', { willReadFrequently: true });
    this.filterBank.resetAll();
    this.cameraActive = true;
  }

  stopCamera(): void {
    this.cameraActive = false;
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
      this.videoEl = null;
    }
  }

  async startMic(): Promise<void> {
    if (this.micActive) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前浏览器不支持麦克风 API。');
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);

    this.micStream = stream;
    this.audioCtx = ctx;
    this.analyser = analyser;
    this.freqBuf = new Uint8Array(analyser.frequencyBinCount);
    this.micActive = true;
  }

  stopMic(): void {
    this.micActive = false;
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) t.stop();
      this.micStream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
    this.analyser = null;
    this.freqBuf = null;
  }

  private clearSpeechTimers(): void {
    if (this.speechTimer !== null) {
      clearTimeout(this.speechTimer);
      this.speechTimer = null;
    }
    if (this.speechStartTimer !== null) {
      clearTimeout(this.speechStartTimer);
      this.speechStartTimer = null;
    }
  }

  private teardownSpeechAudio(): void {
    if (this.speechAudioEl) {
      try {
        this.speechAudioEl.pause();
        this.speechAudioEl.onloadedmetadata = null;
        this.speechAudioEl.onended = null;
        this.speechAudioEl.onerror = null;
        this.speechAudioEl.src = '';
      } catch {
        // ignore audio stop errors
      }
      this.speechAudioEl = null;
    }
    if (this.speechAudioUrl) {
      URL.revokeObjectURL(this.speechAudioUrl);
      this.speechAudioUrl = null;
    }
    this.speechAnalyser = null;
    this.speechFreqBuf = null;
  }

  /** Synchronously unlock/resume one shared AudioContext inside the user click gesture (prevents silent WebAudio hijacking!). */
  private unlockSpeechAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtxCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) return null;
    if (!this.speechAudioCtx || this.speechAudioCtx.state === 'closed') {
      try {
        this.speechAudioCtx = new AudioCtxCtor();
      } catch {
        return null;
      }
    }
    if (this.speechAudioCtx.state === 'suspended') {
      void this.speechAudioCtx.resume().catch(() => {});
    }
    return this.speechAudioCtx;
  }

  private async tryLocalWavTts(
    cleaned: string,
    reqId: number,
    isZh: boolean,
    finishSpeech: (status?: string) => void,
    setStatus: (msg: string) => void,
    opts?: { voice?: string; speed?: number }
  ): Promise<'played' | 'blocked' | 'unavailable'> {
    if (typeof window === 'undefined' || typeof fetch !== 'function' || typeof Audio === 'undefined') {
      return 'unavailable';
    }
    try {
      const resp = await fetch('./__tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: cleaned,
          voice: opts?.voice,
          speed: opts?.speed,
          includeVisemes: true,
        }),
      });
      if (reqId !== this.speechReqSeq) return 'played';
      const ct = resp.headers.get('content-type') ?? '';
      let blob: Blob;
      let voiceName = resp.headers.get('x-tts-voice') ?? (isZh ? 'Tingting' : 'Samantha');
      let engineName = resp.headers.get('x-tts-engine') ?? 'macos-say';
      let visemes: VisemeEvent[] = [];
      if (resp.ok && ct.includes('application/json')) {
        const json = (await resp.json()) as {
          audioBase64?: string;
          voice?: string;
          engine?: string;
          visemes?: VisemeEvent[];
        };
        if (!json.audioBase64) return 'unavailable';
        const bin = atob(json.audioBase64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        blob = new Blob([bytes], { type: 'audio/wav' });
        voiceName = json.voice ?? voiceName;
        engineName = json.engine ?? engineName;
        visemes = Array.isArray(json.visemes) ? json.visemes : [];
      } else if (resp.ok && ct.includes('audio/wav')) {
        blob = await resp.blob();
      } else {
        return 'unavailable';
      }
      if (reqId !== this.speechReqSeq) return 'played';
      if (blob.size <= 4600) {
        return 'unavailable';
      }
      this.speechVisemes = visemes;

      const engineLabel =
        engineName === 'kokoro-v1.1-zh'
          ? `本地 Kokoro ${voiceName} · Apache-2.0`
          : `本地系统 ${voiceName}`;
      const objUrl = URL.createObjectURL(blob);
      const audio = new Audio(objUrl);
      audio.volume = 1;
      audio.muted = false;
      this.speechAudioUrl = objUrl;
      this.speechAudioEl = audio;

      // CRITICAL: ONLY route <audio> through createMediaElementSource if the unlocked AudioContext is actively 'running'.
      // Otherwise a suspended Web Audio graph silently eats 100% of speaker output even when audio.play() resolves!
      let lipMode = visemes.length > 0 ? `音素时间轴口型（${visemes.length} 段）` : '音节驱动口型';
      const ctx = this.speechAudioCtx;
      if (ctx && ctx.state === 'suspended') {
        try {
          await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 80))]);
        } catch {
          // ignore resume failure; fall through to direct speaker playback
        }
      }
      if (ctx && ctx.state === 'running') {
        try {
          const srcNode = ctx.createMediaElementSource(audio);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          srcNode.connect(analyser);
          analyser.connect(ctx.destination);
          this.speechAnalyser = analyser;
          this.speechFreqBuf = new Uint8Array(analyser.frequencyBinCount);
          lipMode = visemes.length > 0 ? `音素时间轴+音频包络（${visemes.length} 段）` : '实时音频驱动口型';
        } catch {
          this.speechAnalyser = null;
          this.speechFreqBuf = null;
        }
      } else {
        this.speechAnalyser = null;
        this.speechFreqBuf = null;
      }

      audio.onloadedmetadata = () => {
        if (reqId !== this.speechReqSeq) return;
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          if (this.speechTimer !== null) clearTimeout(this.speechTimer);
          this.speechTimer = setTimeout(
            () => finishSpeech(`语音播报已完成（${engineLabel}）`),
            Math.ceil((audio.duration + 1.5) * 1000)
          );
        }
      };
      audio.onended = () => {
        if (reqId === this.speechReqSeq) {
          finishSpeech(`语音播报已完成（${engineLabel}）`);
        }
      };
      audio.onerror = () => {
        if (reqId === this.speechReqSeq) {
          finishSpeech('本地音频解码失败，已结束口型模拟');
        }
      };

      await audio.play();
      if (reqId !== this.speechReqSeq) return 'played';
      // Ensure long replies are never prematurely clipped by the short Web-Speech fallback timer
      if (!Number.isFinite(audio.duration) || audio.duration <= 0) {
        if (this.speechTimer !== null) clearTimeout(this.speechTimer);
        this.speechTimer = setTimeout(() => finishSpeech(`语音播报已完成（${engineLabel}）`), 45000);
      }
      setStatus(`正在播报语音（${engineLabel} · ${lipMode}）`);
      return 'played';
    } catch (err) {
      if (reqId !== this.speechReqSeq) return 'played';
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        this.teardownSpeechAudio();
        setStatus('浏览器拦截了音频自动播放，请先点击页面任意空白处再发送；当前仅做口型模拟');
        return 'blocked';
      }
      this.teardownSpeechAudio();
      return 'unavailable';
    }
  }

  speakText(
    text: string,
    onEnd?: () => void,
    onStatus?: (status: string) => void,
    opts?: { voice?: string; speed?: number }
  ): void {
    this.clearSpeechTimers();
    this.teardownSpeechAudio();
    const reqId = ++this.speechReqSeq;
    const cleaned = text.trim();
    if (!cleaned) {
      this.speechSpeaking = false;
      onEnd?.();
      return;
    }

    const isZh = /[\u4e00-\u9fa5]/.test(cleaned);
    const fallbackDurationMs = Math.min(18000, Math.max(1800, cleaned.length * 220));
    const finishSpeech = (status?: string) => {
      if (reqId !== this.speechReqSeq) return;
      if (status) {
        this.speechStatus = status;
        onStatus?.(status);
      }
      this.clearSpeechTimers();
      this.teardownSpeechAudio();
      this.speechSpeaking = false;
      this.speechPhase = 0;
      this.speechVisemes = [];
      onEnd?.();
    };

    const setStatus = (msg: string) => {
      if (reqId !== this.speechReqSeq) return;
      this.speechStatus = msg;
      onStatus?.(msg);
    };

    this.speechSpeaking = true;
    this.speechPhase = 0;
    // Unlock shared AudioContext synchronously inside user click gesture BEFORE async fetch!
    this.unlockSpeechAudioContext();
    // Guaranteed safety cap so mouth lip-sync NEVER stays stuck open even if browser omits onend
    this.speechTimer = setTimeout(() => finishSpeech('口型播报已完成'), fallbackDurationMs);

    void this.tryLocalWavTts(cleaned, reqId, isZh, finishSpeech, setStatus, opts).then((wavOutcome) => {
      if (reqId !== this.speechReqSeq || wavOutcome === 'played' || wavOutcome === 'blocked') {
        return;
      }

      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        setStatus('当前环境无可用语音引擎，已启用纯口型模拟');
        return;
      }

      const synth = window.speechSynthesis;
      const pickVoice = (): SpeechSynthesisVoice | undefined => {
        const voices = synth.getVoices();
        if (!voices.length) return undefined;
        if (isZh) {
          return (
            voices.find((v) => /tingting|meijia|sinji|xiaoxiao|huihui|yaoyao|google.*普通话|zh-cn/i.test(`${v.name} ${v.lang}`)) ??
            voices.find((v) => v.lang.toLowerCase().startsWith('zh'))
          );
        }
        return voices.find((v) => v.lang.toLowerCase().startsWith('en'));
      };

      try {
        const wasActive = synth.speaking || synth.pending;
        if (wasActive) synth.cancel();
        if (synth.paused) synth.resume();

        const startUtterance = () => {
          if (reqId !== this.speechReqSeq) return;
          const startedAt = performance.now();
          const voices = synth.getVoices();
          const zhCount = voices.filter((v) => v.lang.toLowerCase().startsWith('zh')).length;
          const utter = new SpeechSynthesisUtterance(cleaned);
          utter.lang = isZh ? 'zh-CN' : 'en-US';
          utter.volume = 1;
          utter.rate = 1.03;
          utter.pitch = 1.08;
          const chosen = pickVoice();
          if (chosen) {
            utter.voice = chosen;
            setStatus(`本地语音不可用，已切换浏览器语音「${chosen.name}」`);
          } else {
            setStatus(`未检测到可用${isZh ? '中文' : ''}语音（共 ${voices.length} 个 / 中文 ${zhCount} 个），已尝试默认播报`);
          }
          utter.onend = () => {
            const elapsedMs = Math.round(performance.now() - startedAt);
            if (cleaned.length >= 4 && elapsedMs < 450) {
              finishSpeech(
                `浏览器语音在 ${(elapsedMs / 1000).toFixed(2)}s 内空结束（无实际音频输出，语音库 ${voices.length} 个）；请用含本地语音服务的预览页或 Chrome/Safari 打开`
              );
            } else {
              finishSpeech('语音播报已完成（浏览器语音）');
            }
          };
          utter.onerror = (ev) => {
            if (ev.error === 'interrupted' || ev.error === 'canceled') return;
            setStatus(`浏览器语音播放受阻 (${ev.error})，当前仅做口型模拟`);
          };
          synth.speak(utter);
        };

        // Defer slightly after cancel() to avoid Chromium/WebKit silently dropping synchronous speak()
        if (wasActive) {
          this.speechStartTimer = setTimeout(startUtterance, 60);
        } else {
          startUtterance();
        }
      } catch {
        setStatus('浏览器语音接口不可用，已切换为纯口型模拟');
      }
    });
  }

  stopSpeech(): void {
    this.speechReqSeq++;
    this.clearSpeechTimers();
    this.teardownSpeechAudio();
    this.speechSpeaking = false;
    this.speechPhase = 0;
    this.speechVisemes = [];
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  /**
   * Sample local face brightness/skin-centroid + microphone FFT + speech envelope,
   * smoothed with One-Euro adaptive filter.
   */
  sample(dt: number, out: Partial<TrackingReading>): void {
    if (this.cameraActive && this.videoEl && this.videoEl.readyState >= 2) {
      const ark = this.externalFaceTracker?.isReady
        ? this.externalFaceTracker.detect(this.videoEl, performance.now())
        : null;
      if (ark) {
        if (ark.headX !== undefined) out.headX = this.filterBank.filter('headX', ark.headX, dt);
        if (ark.headY !== undefined) out.headY = this.filterBank.filter('headY', ark.headY, dt);
        if (ark.headZ !== undefined) out.headZ = this.filterBank.filter('headZ', ark.headZ, dt);
        if (ark.eyeOpenL !== undefined) out.eyeOpenL = this.filterBank.filter('eyeOpenL', ark.eyeOpenL, dt);
        if (ark.eyeOpenR !== undefined) out.eyeOpenR = this.filterBank.filter('eyeOpenR', ark.eyeOpenR, dt);
        if (ark.eyeBallX !== undefined) out.eyeBallX = this.filterBank.filter('eyeBallX', ark.eyeBallX, dt);
        if (ark.eyeBallY !== undefined) out.eyeBallY = this.filterBank.filter('eyeBallY', ark.eyeBallY, dt);
        if (ark.browY !== undefined) out.browY = this.filterBank.filter('browY', ark.browY, dt);
        if (ark.mouthOpen !== undefined && !this.micActive && !this.speechSpeaking) {
          out.mouthOpen = this.filterBank.filter('mouthOpen', ark.mouthOpen, dt);
        }
        if (ark.mouthForm !== undefined && !this.micActive && !this.speechSpeaking) {
          out.mouthForm = this.filterBank.filter('mouthForm', ark.mouthForm, dt);
        }
      } else if (this.probeCtx) {
        const ctx = this.probeCtx;
        ctx.drawImage(this.videoEl, 0, 0, 64, 48);
        const data = ctx.getImageData(0, 0, 64, 48).data;

        let sumW = 0;
        let sumX = 0;
        let sumY = 0;
        let eyeRegionDark = 0;

        for (let y = 6; y < 42; y++) {
          for (let x = 10; x < 54; x++) {
            const i = (y * 64 + x) * 4;
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const isSkinLike = r > g && r - b > 14 && r > 70;
            const w = isSkinLike ? 1.0 : 0.08;
            sumW += w;
            sumX += (x / 64) * w;
            sumY += (y / 48) * w;
            if (y >= 14 && y <= 24 && x >= 20 && x <= 44) {
              eyeRegionDark += 1 - (r + g + b) / (3 * 255);
            }
          }
        }

        if (sumW > 1) {
          const cx = sumX / sumW;
          const cy = sumY / sumW;
          const rawHeadX = clamp((0.5 - cx) * 4.2, -1, 1);
          const rawHeadY = clamp((0.46 - cy) * 4.0, -1, 1);
          const rawHeadZ = clamp((cx - this.prevCx) * 18, -0.7, 0.7);
          this.prevCx = cx * 0.3 + this.prevCx * 0.7;
          this.prevCy = cy * 0.3 + this.prevCy * 0.7;

          out.headX = this.filterBank.filter('headX', rawHeadX, dt);
          out.headY = this.filterBank.filter('headY', rawHeadY, dt);
          out.headZ = this.filterBank.filter('headZ', rawHeadZ, dt);
          out.browY = this.filterBank.filter('browY', rawHeadY * 0.5, dt);

          const blinkNorm = clamp(1 - (eyeRegionDark / 260 - 0.35) * 1.4, 0.15, 1);
          const smoothBlink = this.filterBank.filter('eyeOpenL', blinkNorm, dt);
          out.eyeOpenL = smoothBlink;
          out.eyeOpenR = smoothBlink;
        }
      }
    }

    if (this.micActive && this.analyser && this.freqBuf) {
      this.analyser.getByteFrequencyData(this.freqBuf as Uint8Array<ArrayBuffer>);
      let lowSum = 0;
      let highSum = 0;
      for (let i = 1; i < 24; i++) lowSum += this.freqBuf[i];
      for (let i = 24; i < 64; i++) highSum += this.freqBuf[i];

      const rms = clamp(lowSum / (23 * 130), 0, 1);
      const bright = clamp((highSum / 40 - lowSum / 23) / 60, -1, 1);
      out.mouthOpen = this.filterBank.filter('mouthOpen', rms, dt);
      out.mouthForm = this.filterBank.filter('mouthForm', bright, dt);
    } else if (this.speechSpeaking) {
      let rmsBoost = 1.0;
      let fftOpen: number | null = null;
      let fftForm: number | null = null;
      if (this.speechAnalyser && this.speechFreqBuf && this.speechAudioEl && !this.speechAudioEl.paused) {
        this.speechAnalyser.getByteFrequencyData(this.speechFreqBuf as Uint8Array<ArrayBuffer>);
        let lowSum = 0;
        let highSum = 0;
        for (let i = 1; i < 24; i++) lowSum += this.speechFreqBuf[i];
        for (let i = 24; i < 64; i++) highSum += this.speechFreqBuf[i];
        fftOpen = clamp(lowSum / (23 * 105), 0, 1);
        fftForm = clamp((highSum / 40 - lowSum / 23) / 55, -0.8, 0.85);
        rmsBoost = clamp(0.65 + fftOpen * 0.55, 0.65, 1.15);
      }

      if (this.speechVisemes.length > 0 && this.speechAudioEl && !this.speechAudioEl.paused) {
        const curMs = this.speechAudioEl.currentTime * 1000;
        let ev: VisemeEvent | null = null;
        for (let i = 0; i < this.speechVisemes.length; i++) {
          const v = this.speechVisemes[i];
          if (curMs >= v.startMs && curMs <= v.endMs) {
            ev = v;
            break;
          }
        }
        const rawOpen = ev ? clamp(ev.open * rmsBoost, 0, 1) : 0;
        const rawForm = ev ? ev.form : 0.14;
        const blendedOpen = fftOpen !== null ? rawOpen * 0.78 + fftOpen * 0.22 : rawOpen;
        out.mouthOpen = this.filterBank.filter('mouthOpen', blendedOpen, dt);
        out.mouthForm = this.filterBank.filter('mouthForm', rawForm, dt);
        // Subtle prosody head-nod / brow lift on stressed open vowels (A/O/E)
        if (ev && (ev.code === 'A' || ev.code === 'O') && ev.open > 0.55 && !this.cameraActive) {
          out.browY = this.filterBank.filter('browY', 0.14 * ev.open, dt);
        }
      } else if (fftOpen !== null && fftForm !== null) {
        out.mouthOpen = this.filterBank.filter('mouthOpen', fftOpen, dt);
        out.mouthForm = this.filterBank.filter('mouthForm', fftForm, dt);
      } else {
        this.speechPhase += dt * 13.5;
        const env = clamp(
          0.45 + 0.38 * Math.sin(this.speechPhase) + 0.17 * Math.cos(this.speechPhase * 1.73),
          0.08,
          0.95
        );
        out.mouthOpen = env;
        out.mouthForm = Math.sin(this.speechPhase * 0.61) * 0.7;
      }
    }
  }

  dispose(): void {
    this.stopCamera();
    this.stopMic();
    this.stopSpeech();
    this.externalFaceTracker?.dispose();
    this.externalFaceTracker = null;
  }
}
