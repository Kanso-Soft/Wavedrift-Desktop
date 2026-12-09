import { dspApi, type OutputLimiterMode } from "../api";
import type { DspItemConfig, ParametricBand } from "../lib/dsp";
import {
  EQ31_FREQUENCIES_HZ,
  EQ_FREQUENCIES as EQ_FREQUENCIES_18_STR,
  analyzeGraphicCurveStats,
  computeRbjBiquadCoeffs,
  createSynthRoomImpulse,
  synthesizeMinPhaseFir,
} from "../lib/dsp";

const EQ_FREQUENCIES_18 = EQ_FREQUENCIES_18_STR.map((f) => {
  if (f.endsWith("k")) return parseFloat(f) * 1000;
  return parseFloat(f);
});

interface ChainStage {
  inNode: AudioNode;
  outNode: AudioNode;
}

interface CachedImpulse {
  buffer: AudioBuffer;
  peakDb: number;
  sampleRate: number;
}

function measureAudioBufferPeakDb(buffer: AudioBuffer): number {
  let maxAbs = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > maxAbs) maxAbs = a;
    }
  }
  return maxAbs > 1e-9 ? 20 * Math.log10(maxAbs) : -120;
}

const SAFETY_WORKLET_NAME = "wavedrift-output-safety";

const SAFETY_WORKLET_CODE = `
class WavedriftOutputSafetyProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mode = 0;
    this.ceiling = 1.0;
    this.gain = 1.0;
    this.holdCounter = 0;
    this.env = new Float32Array(256);
    this.port.onmessage = (e) => {
      const d = e.data;
      if (!d) return;
      if (typeof d.mode === "number") {
        if (this.mode !== d.mode) {
          this.gain = 1.0;
          this.holdCounter = 0;
        }
        this.mode = d.mode;
      }
      if (typeof d.ceiling === "number" && Number.isFinite(d.ceiling)) {
        this.ceiling = Math.max(0.06, Math.min(1.0, d.ceiling));
      }
    };
  }

  softCeiling(x, thresh, maxCeil) {
    if (!Number.isFinite(x)) return 0;
    const ax = Math.abs(x);
    if (ax <= thresh) return x;
    const headroom = Math.max(1e-4, maxCeil - thresh);
    const excess = (ax - thresh) / headroom;
    const soft = Math.min(maxCeil, thresh + headroom * Math.tanh(excess));
    return x >= 0 ? soft : -soft;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0 || !output || output.length === 0) return true;

    const chCount = Math.min(input.length, output.length);
    const n = input[0].length;
    if (n === 0) return true;

    if (this.mode === 0) {
      if (this.gain < 0.9999 || this.holdCounter > 0) {
        this.gain = 1.0;
        this.holdCounter = 0;
      }
      for (let c = 0; c < chCount; c++) {
        output[c].set(input[c]);
      }
      return true;
    }

    if (this.mode === 1) {
      if (this.gain < 0.9999 || this.holdCounter > 0) {
        this.gain = 1.0;
        this.holdCounter = 0;
      }
      const kneeStart = 0.996;
      let blockPeak = 0;
      for (let c = 0; c < chCount; c++) {
        const chIn = input[c];
        for (let i = 0; i < n; i++) {
          const s = chIn[i];
          const a = Number.isFinite(s) ? Math.abs(s) : 1.0;
          if (a > blockPeak) blockPeak = a;
        }
      }
      if (blockPeak <= 1.0) {
        for (let c = 0; c < chCount; c++) {
          output[c].set(input[c]);
        }
        return true;
      }
      for (let c = 0; c < chCount; c++) {
        const chIn = input[c];
        const chOut = output[c];
        for (let i = 0; i < n; i++) {
          chOut[i] = this.softCeiling(chIn[i], kneeStart, 1.0);
        }
      }
      return true;
    }

    const ceil = this.ceiling;
    let blockPeak = 0;
    for (let c = 0; c < chCount; c++) {
      const chIn = input[c];
      for (let i = 0; i < n; i++) {
        const s = chIn[i];
        const a = Number.isFinite(s) ? Math.abs(s) : ceil;
        if (a > blockPeak) blockPeak = a;
      }
    }

    if (blockPeak <= ceil && this.gain >= 0.9999) {
      for (let c = 0; c < chCount; c++) {
        output[c].set(input[c]);
      }
      return true;
    }

    if (this.env.length < n) {
      this.env = new Float32Array(n);
    }

    const sr = Math.max(8000, sampleRate);
    const attackDecay = Math.exp(-1.0 / (0.002 * sr));
    const overshootT = Math.max(0, Math.min(1, (blockPeak - ceil) / 0.25));
    const holdSamples = Math.floor((0.005 + 0.025 * overshootT) * sr);
    const relCoeff = Math.exp(-1.0 / ((0.040 + 0.060 * overshootT) * sr));
    const targetCeil = ceil * 0.998;
    const kneeStart = ceil * 0.996;

    for (let i = 0; i < n; i++) {
      let framePeak = 0;
      for (let c = 0; c < chCount; c++) {
        const s = input[c][i];
        const a = Number.isFinite(s) ? Math.abs(s) : ceil;
        if (a > framePeak) framePeak = a;
      }
      this.env[i] = framePeak > ceil ? Math.min(1.0, targetCeil / framePeak) : 1.0;
    }

    let nextReq = 1.0;
    for (let i = n - 1; i >= 0; i--) {
      nextReq = 1.0 - (1.0 - nextReq) * attackDecay;
      const r = Math.min(this.env[i], nextReq);
      this.env[i] = r;
      nextReq = r;
    }

    for (let i = 0; i < n; i++) {
      const req = this.env[i];
      if (req < this.gain) {
        this.gain = req;
        this.holdCounter = holdSamples;
      } else if (this.holdCounter > 0) {
        this.holdCounter--;
      } else {
        this.gain = relCoeff * this.gain + (1.0 - relCoeff) * req;
      }
      for (let c = 0; c < chCount; c++) {
        const x = input[c][i];
        const safeX = Number.isFinite(x) ? x : 0;
        output[c][i] = this.softCeiling(safeX * this.gain, kneeStart, ceil);
      }
    }
    return true;
  }
}
registerProcessor("${SAFETY_WORKLET_NAME}", WavedriftOutputSafetyProcessor);
`;

export class VideoAudioDspEngine {
  private ctx: AudioContext | null = null;
  private sources: WeakMap<HTMLMediaElement, MediaElementAudioSourceNode> = new WeakMap();
  private attachedElement: HTMLMediaElement | null = null;
  private inputNode: GainNode | null = null;
  private dspChainNodes: AudioNode[] = [];
  private dialogueCompressor: DynamicsCompressorNode | null = null;
  private dialogueMakeup: GainNode | null = null;
  private globalPreamp: GainNode | null = null;
  private outputGain: GainNode | null = null;
  private softClipPreGain: GainNode | null = null;
  private softClipShaper: WaveShaperNode | null = null;
  private hardLimiter: DynamicsCompressorNode | null = null;
  private safetyWorkletNode: AudioWorkletNode | null = null;
  private safetyWorkletReady: boolean = false;
  private safetyWorkletInitStarted: boolean = false;
  private masterEnabled: boolean = true;
  private dialogueBoostEnabled: boolean = false;
  private currentChain: DspItemConfig[] = [];
  private currentVolume: number = 1.0;
  private currentPreampDb: number = 0;
  private outputLimiterMode: OutputLimiterMode = "off";
  private hardLimiterThresholdDb: number = 0;

  // Impulse response & Minimum-Phase FIR AudioBuffer caches
  private irCache: Map<string, CachedImpulse> = new Map();
  private irPending: Set<string> = new Set();
  private irFailed: Set<string> = new Set();
  private firCache: Map<string, AudioBuffer> = new Map();

  constructor() {}

  public init(mediaElement: HTMLMediaElement): void {
    if (typeof window === "undefined") return;

    if (!this.ctx) {
      const w = window as Window & { webkitAudioContext?: typeof AudioContext };
      const AudioCtx = window.AudioContext || w.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
    }

    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }

    if (!this.inputNode) {
      this.setupBaseGraph();
    }

    this.attachElement(mediaElement);
  }

  /** True once the Web Audio graph actually owns this element's output —
   * from this point on `HTMLMediaElement.volume` no longer reaches the
   * speakers on its own (Web Audio routes it exclusively), so callers must
   * stop using it as a second, independent gain control. */
  public isGraphActive(): boolean {
    return (
      this.ctx !== null &&
      this.attachedElement !== null &&
      this.sources.has(this.attachedElement)
    );
  }

  /** Resets failed-path cache so user can retry loading a fixed IR file path. */
  public clearImpulseFailures(): void {
    this.irFailed.clear();
  }

  private setupBaseGraph(): void {
    if (!this.ctx) return;

    // 1. Input Node
    this.inputNode = this.ctx.createGain();
    this.inputNode.gain.value = 1.0;

    // 2. Dialogue Compressor + its makeup gain
    this.dialogueCompressor = this.ctx.createDynamicsCompressor();
    this.dialogueCompressor.threshold.value = 0; // 0 dB = bypass
    this.dialogueCompressor.knee.value = 30;
    this.dialogueCompressor.ratio.value = 1; // 1:1 = bypass
    this.dialogueCompressor.attack.value = 0.003;
    this.dialogueCompressor.release.value = 0.25;
    this.dialogueMakeup = this.ctx.createGain();
    this.dialogueMakeup.gain.value = 1.0;

    // 3. Global Preamp (up to +20 dB) before player volume & hard limiter
    this.globalPreamp = this.ctx.createGain();
    this.globalPreamp.gain.value = this.dbToLinear(this.currentPreampDb);

    // 4. Output Gain (player volume 0..1.0) UPSTREAM of optional output safety stage
    // so lowering player volume provides genuine 32-bit float headroom.
    this.outputGain = this.ctx.createGain();
    this.outputGain.gain.value = this.currentVolume;

    // 5a. Soft Clip stage (pre-gain 0.25x -> 65537-point [-4..+4] curve: 1:1 linear
    // below 0.996, smooth tanh rounding only on peaks > 0 dBFS, zero gain reduction/pumping)
    this.softClipPreGain = this.ctx.createGain();
    this.softClipPreGain.gain.value = 0.25;
    this.softClipShaper = this.ctx.createWaveShaper();
    const curveLen = 65537;
    const curve = new Float32Array(curveLen);
    const knee = 0.996;
    const headroom = 1.0 - knee;
    for (let i = 0; i < curveLen; i++) {
      const u = (2 * i) / (curveLen - 1) - 1;
      const v = u * 4.0;
      const av = Math.abs(v);
      if (av <= knee) {
        curve[i] = v;
      } else {
        const excess = (av - knee) / headroom;
        const shaped = Math.min(1.0, knee + headroom * Math.tanh(excess));
        curve[i] = v >= 0 ? shaped : -shaped;
      }
    }
    this.softClipShaper.curve = curve;
    // Do not use 2x/4x oversample in WaveShaper fallback: downsampling filters
    // can ring past 1.0 and color sub-threshold audio. AudioWorklet handles full precision.
    this.softClipShaper.oversample = "none";

    // 5b. Fallback Lookahead Limiter stage (used briefly until AudioWorklet is ready)
    this.hardLimiter = this.ctx.createDynamicsCompressor();
    this.dialogueCompressor.connect(this.dialogueMakeup);
    this.dialogueMakeup.connect(this.globalPreamp);
    this.globalPreamp.connect(this.outputGain);
    this.applyOutputLimiterRouting();

    void this.initSafetyWorklet();
    this.rebuildChain();
  }

  private async initSafetyWorklet(): Promise<void> {
    if (!this.ctx || this.safetyWorkletInitStarted || typeof AudioWorkletNode === "undefined" || !this.ctx.audioWorklet) {
      return;
    }
    this.safetyWorkletInitStarted = true;
    try {
      const blob = new Blob([SAFETY_WORKLET_CODE], { type: "application/javascript; charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      try {
        await this.ctx.audioWorklet.addModule(blobUrl);
      } catch {
        // Fallback to Data URI in restrictive schemes/environments
        const dataUri = `data:application/javascript;charset=utf-8,${encodeURIComponent(SAFETY_WORKLET_CODE)}`;
        await this.ctx.audioWorklet.addModule(dataUri);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
      if (!this.ctx) return;
      this.safetyWorkletNode = new AudioWorkletNode(this.ctx, SAFETY_WORKLET_NAME);
      this.safetyWorkletReady = true;
      this.applyOutputLimiterRouting();
    } catch (err) {
      console.warn("Cinema AudioWorklet unavailable, using WebAudio node fallback:", err);
    }
  }

  public attachElement(mediaElement: HTMLMediaElement): void {
    if (!this.ctx || !this.inputNode) return;

    let source = this.sources.get(mediaElement);
    if (!source) {
      try {
        source = this.ctx.createMediaElementSource(mediaElement);
        this.sources.set(mediaElement, source);
      } catch (e) {
        console.warn("Could not create MediaElementSource:", e);
        return;
      }
    }

    if (this.attachedElement && this.attachedElement !== mediaElement) {
      const prevSource = this.sources.get(this.attachedElement);
      if (prevSource) {
        try {
          prevSource.disconnect();
        } catch {}
      }
    }
    this.attachedElement = mediaElement;

    try {
      source.disconnect();
    } catch {}
    source.connect(this.inputNode);
  }

  /**
   * Applies the full DSP chain from the shared Wavedrift DSP system.
   */
  public applyDspChain(chain: DspItemConfig[], masterEnabled: boolean = true): void {
    this.currentChain = chain;
    this.masterEnabled = masterEnabled;
    this.rebuildChain();
  }

  private createBiquadOrIirStage(
    type: string,
    freqRaw: number,
    gainRaw: number,
    qRaw: number
  ): ChainStage | null {
    if (!this.ctx) return null;
    const freq = Math.max(10, Math.min(Number.isFinite(freqRaw) ? freqRaw : 1000, this.ctx.sampleRate * 0.495));
    const q = Math.max(0.05, Math.min(Number.isFinite(qRaw) ? qRaw : 1.41, 25.0));
    const gain = Number.isFinite(gainRaw) ? gainRaw : 0;

    // Web Audio BiquadFilterNode ignores .Q for lowshelf/highshelf (forces S=1 / Q=0.7071).
    // Use IIRFilterNode with exact RBJ cookbook coefficients so AutoEQ & user shelf Q match Studio 0.00 dB.
    if (type === "LS" || type === "HS") {
      if (Math.abs(gain) < 1e-4) return null;
      const c = computeRbjBiquadCoeffs(type, freq, gain, q, this.ctx.sampleRate);
      if (!c) return null;
      const iir = this.ctx.createIIRFilter([c.b0, c.b1, c.b2], [1, c.a1, c.a2]);
      this.dspChainNodes.push(iir);
      return { inNode: iir, outNode: iir };
    }

    if (type === "PK" && Math.abs(gain) < 1e-4) {
      return null;
    }

    const filter = this.ctx.createBiquadFilter();
    filter.frequency.value = freq;
    filter.Q.value = q;
    filter.gain.value = gain;

    switch (type) {
      case "PK":
        filter.type = "peaking";
        break;
      case "LP":
        filter.type = "lowpass";
        break;
      case "HP":
        filter.type = "highpass";
        break;
      case "BP":
        filter.type = "bandpass";
        break;
      case "NO":
        filter.type = "notch";
        break;
      case "AP":
        filter.type = "allpass";
        break;
      default:
        filter.type = "peaking";
        break;
    }

    this.dspChainNodes.push(filter);
    return { inNode: filter, outNode: filter };
  }

  private getOrBuildMinPhaseFirBuffer(
    freqs: number[],
    gains: number[],
    preamp: number
  ): AudioBuffer | null {
    if (!this.ctx) return null;
    const sr = this.ctx.sampleRate;
    const sig = `${sr}|${preamp.toFixed(3)}|${freqs.map((f) => f.toFixed(2)).join(",")}|${gains
      .map((g) => (g ?? 0).toFixed(3))
      .join(",")}`;

    const existing = this.firCache.get(sig);
    if (existing) return existing;

    const taps = synthesizeMinPhaseFir(freqs, gains, preamp, sr, 8192);
    const buffer = this.ctx.createBuffer(1, taps.length, sr);
    buffer.copyToChannel(new Float32Array(taps), 0);

    if (this.firCache.size > 24) {
      const oldestKey = this.firCache.keys().next().value;
      if (oldestKey !== undefined) this.firCache.delete(oldestKey);
    }
    this.firCache.set(sig, buffer);
    return buffer;
  }

  private async loadImpulseIntoCache(impulsePath: string, targetSampleRate: number): Promise<void> {
    const key = `path|${impulsePath}|${targetSampleRate}`;
    if (this.irCache.has(key) || this.irPending.has(key) || this.irFailed.has(key)) return;

    this.irPending.add(key);
    try {
      const payload = await dspApi.loadImpulse(impulsePath);
      if (!this.ctx || payload.left.length === 0) {
        this.irFailed.add(key);
        return;
      }

      const len = payload.left.length;
      const srcRate = Math.max(8000, Math.min(384000, payload.sampleRate || targetSampleRate));
      const isStereo = payload.right.length === len;
      const channels = isStereo ? 2 : 1;

      let rawBuf = this.ctx.createBuffer(channels, len, srcRate);
      rawBuf.copyToChannel(new Float32Array(payload.left), 0);
      if (isStereo) {
        rawBuf.copyToChannel(new Float32Array(payload.right), 1);
      }

      let peakDb = Number.isFinite(payload.peakDb) ? payload.peakDb : measureAudioBufferPeakDb(rawBuf);

      // Resample offline if the WAV impulse sample rate differs from active AudioContext rate
      if (Math.abs(srcRate - targetSampleRate) > 1 && typeof OfflineAudioContext !== "undefined") {
        const resampledLen = Math.max(1, Math.round((len * targetSampleRate) / srcRate));
        const offline = new OfflineAudioContext(channels, resampledLen, targetSampleRate);
        const srcNode = offline.createBufferSource();
        srcNode.buffer = rawBuf;
        srcNode.connect(offline.destination);
        srcNode.start(0);
        rawBuf = await offline.startRendering();
        // Keep analytical FFT peakDb from Rust unless offline resample significantly changed peak
        if (!Number.isFinite(peakDb)) {
          peakDb = measureAudioBufferPeakDb(rawBuf);
        }
      }

      if (this.irCache.size > 16) {
        const oldestKey = this.irCache.keys().next().value;
        if (oldestKey !== undefined) this.irCache.delete(oldestKey);
      }
      this.irCache.set(key, { buffer: rawBuf, peakDb, sampleRate: targetSampleRate });

      // Refresh graph automatically if this path is still in the active Cinema chain
      if (this.ctx) {
        this.rebuildChain();
      }
    } catch (e) {
      console.warn("Cinema IR load failed:", impulsePath, e);
      this.irFailed.add(key);
    } finally {
      this.irPending.delete(key);
    }
  }

  private getOrBuildSynthRoomImpulse(preset: string, stereoWidth: number): CachedImpulse | null {
    if (!this.ctx) return null;
    const sr = this.ctx.sampleRate;
    const width = Number.isFinite(stereoWidth) ? Math.max(0, Math.min(1.5, stereoWidth)) : 1.0;
    const key = `synth|${preset}|${width.toFixed(2)}|${sr}`;
    const existing = this.irCache.get(key);
    if (existing) return existing;

    const { left, right } = createSynthRoomImpulse(preset, width, sr);
    const buffer = this.ctx.createBuffer(2, left.length, sr);
    buffer.copyToChannel(new Float32Array(left), 0);
    buffer.copyToChannel(new Float32Array(right), 1);

    const entry: CachedImpulse = {
      buffer,
      peakDb: 0,
      sampleRate: sr,
    };
    this.irCache.set(key, entry);
    return entry;
  }

  private createConvolverStage(
    buffer: AudioBuffer,
    dryWetFraction: number,
    wetGainDb: number
  ): ChainStage | null {
    if (!this.ctx) return null;
    const mix = Math.max(0, Math.min(1, dryWetFraction));
    const safeDb = Number.isFinite(wetGainDb) ? Math.max(-60, Math.min(24, wetGainDb)) : 0;

    const convolver = this.ctx.createConvolver();
    // Critical: Web Audio defaults normalize = true, which scales IR RMS arbitrarily and breaks
    // user gainDb, FIR EQ target curves, and MConvolutionEZ peak stabilization!
    convolver.normalize = false;
    convolver.buffer = buffer;

    if (mix >= 0.999) {
      if (Math.abs(safeDb) < 1e-4) {
        this.dspChainNodes.push(convolver);
        return { inNode: convolver, outNode: convolver };
      }
      const wetGain = this.ctx.createGain();
      wetGain.gain.value = this.dbToLinear(safeDb);
      convolver.connect(wetGain);
      this.dspChainNodes.push(convolver, wetGain);
      return { inNode: convolver, outNode: wetGain };
    }

    const stageIn = this.ctx.createGain();
    const dryGain = this.ctx.createGain();
    const wetGain = this.ctx.createGain();
    const stageOut = this.ctx.createGain();

    dryGain.gain.value = 1.0 - mix;
    wetGain.gain.value = mix * this.dbToLinear(safeDb);

    stageIn.connect(dryGain);
    dryGain.connect(stageOut);

    stageIn.connect(convolver);
    convolver.connect(wetGain);
    wetGain.connect(stageOut);

    this.dspChainNodes.push(stageIn, dryGain, convolver, wetGain, stageOut);
    return { inNode: stageIn, outNode: stageOut };
  }

  private createCrossfeedStage(cutoffHz: number, feedLevelDb: number): ChainStage | null {
    if (!this.ctx) return null;
    const fc = Math.max(200, Math.min(2000, cutoffHz));
    const crossLinear = Math.pow(10, Math.min(0, Math.max(-24, feedLevelDb)) / 20);
    const directGainVal = 1.0 / (1.0 + crossLinear);
    const crossGainVal = crossLinear * directGainVal;

    const alpha = 1.0 - Math.exp((-2 * Math.PI * fc) / this.ctx.sampleRate);
    const decay = 1.0 - alpha;

    const splitter = this.ctx.createChannelSplitter(2);
    const merger = this.ctx.createChannelMerger(2);

    const directL = this.ctx.createGain();
    const directR = this.ctx.createGain();
    directL.gain.value = directGainVal;
    directR.gain.value = directGainVal;

    const lpLtoR = this.ctx.createIIRFilter([alpha, 0], [1, -decay]);
    const lpRtoL = this.ctx.createIIRFilter([alpha, 0], [1, -decay]);

    const crossLtoR = this.ctx.createGain();
    const crossRtoL = this.ctx.createGain();
    crossLtoR.gain.value = crossGainVal;
    crossRtoL.gain.value = crossGainVal;

    // L_out = L * direct + LP(R) * cross
    splitter.connect(directL, 0);
    directL.connect(merger, 0, 0);
    splitter.connect(lpRtoL, 1);
    lpRtoL.connect(crossRtoL);
    crossRtoL.connect(merger, 0, 0);

    // R_out = R * direct + LP(L) * cross
    splitter.connect(directR, 1);
    directR.connect(merger, 0, 1);
    splitter.connect(lpLtoR, 0);
    lpLtoR.connect(crossLtoR);
    crossLtoR.connect(merger, 0, 1);

    this.dspChainNodes.push(
      splitter,
      merger,
      directL,
      directR,
      lpLtoR,
      lpRtoL,
      crossLtoR,
      crossRtoL
    );
    return { inNode: splitter, outNode: merger };
  }

  private createMonoDownmixStage(mode: string, sumGainDb: number): ChainStage | null {
    if (!this.ctx) return null;
    const splitter = this.ctx.createChannelSplitter(2);
    const monoBus = this.ctx.createGain();
    const merger = this.ctx.createChannelMerger(2);

    const gL = this.ctx.createGain();
    const gR = this.ctx.createGain();
    const sumLin = this.dbToLinear(Math.max(-12, Math.min(6, sumGainDb)));

    switch (mode) {
      case "left":
        gL.gain.value = 1.0;
        gR.gain.value = 0.0;
        break;
      case "right":
        gL.gain.value = 0.0;
        gR.gain.value = 1.0;
        break;
      case "diff":
        gL.gain.value = sumLin;
        gR.gain.value = -sumLin;
        break;
      default: // "sum"
        gL.gain.value = sumLin;
        gR.gain.value = sumLin;
        break;
    }

    splitter.connect(gL, 0);
    splitter.connect(gR, 1);
    gL.connect(monoBus);
    gR.connect(monoBus);
    monoBus.connect(merger, 0, 0);
    monoBus.connect(merger, 0, 1);

    this.dspChainNodes.push(splitter, gL, gR, monoBus, merger);
    return { inNode: splitter, outNode: merger };
  }

  private rebuildChain(): void {
    if (!this.ctx || !this.inputNode || !this.dialogueCompressor || !this.globalPreamp) return;

    // 1. Disconnect input and existing chain nodes
    try {
      this.inputNode.disconnect();
    } catch {}
    for (const node of this.dspChainNodes) {
      try {
        node.disconnect();
      } catch {}
    }
    this.dspChainNodes = [];

    // 2. Build stages from chain if master is enabled
    const stages: ChainStage[] = [];

    if (this.masterEnabled && this.currentChain && this.currentChain.length > 0) {
      for (const item of this.currentChain) {
        if (!item.enabled) continue;

        switch (item.dspType) {
          // Equalizer APO - Parametric EQ
          case "equalizer_apo_param": {
            const preampDb = Number(item.params?.preamp ?? 0);
            if (Math.abs(preampDb) > 1e-4) {
              const preamp = this.ctx.createGain();
              preamp.gain.value = this.dbToLinear(preampDb);
              this.dspChainNodes.push(preamp);
              stages.push({ inNode: preamp, outNode: preamp });
            }
            const bands: ParametricBand[] = (item.params?.bands as ParametricBand[]) || [];
            for (const b of bands) {
              if (!b.enabled) continue;
              const stage = this.createBiquadOrIirStage(
                b.type,
                b.freq || 1000,
                b.gain || 0,
                b.q || 1.41
              );
              if (stage) stages.push(stage);
            }
            break;
          }

          // 18-Band EQ (Legacy foobar2000 / AIMP)
          case "equalizer_18":
          case "equalizer_18band": {
            const preampDb = Number(item.params?.preamp ?? 0);
            if (Math.abs(preampDb) > 1e-4) {
              const preamp = this.ctx.createGain();
              preamp.gain.value = this.dbToLinear(preampDb);
              this.dspChainNodes.push(preamp);
              stages.push({ inNode: preamp, outNode: preamp });
            }
            const gains: number[] = (item.params?.bands as number[]) || [];
            EQ_FREQUENCIES_18.forEach((freq, idx) => {
              const gain = gains[idx] ?? 0;
              if (Math.abs(gain) > 0.05) {
                const type =
                  idx === 0 ? "LS" : idx === EQ_FREQUENCIES_18.length - 1 ? "HS" : "PK";
                const stage = this.createBiquadOrIirStage(type, freq, gain, idx === 0 || idx === EQ_FREQUENCIES_18.length - 1 ? 0.7071 : 1.4);
                if (stage) stages.push(stage);
              }
            });
            break;
          }

          // 31-Band / GraphicEQ — synthesized 8192-tap Minimum-Phase FIR ConvolverNode!
          // Eliminates adjacent peaking-filter constructive overlap (+11.4 dB error on AutoEQ 127-band)
          // while preserving near-zero latency (<1 ms group delay) for video lip-sync.
          case "equalizer_apo_graphic":
          case "equalizer_31":
          case "equalizer_31band": {
            const preampDb = Number(item.params?.preamp ?? 0);
            const gains: number[] =
              (item.params?.graphicBands as number[]) ||
              (item.params?.bands as number[]) ||
              [];
            const customFreqs = item.params?.frequencies as number[] | undefined;
            const freqs =
              customFreqs && customFreqs.length > 0 ? customFreqs : EQ31_FREQUENCIES_HZ;
            const normalizePeaks = Boolean(item.params?.normalizePeaks ?? true);

            const hasAnyChange =
              Math.abs(preampDb) > 0.01 ||
              gains.some((g) => Math.abs(g ?? 0) > 0.01);

            if (hasAnyChange && freqs.length > 0) {
              let effectivePreamp = preampDb;
              if (normalizePeaks) {
                const stats = analyzeGraphicCurveStats(freqs, gains, preampDb);
                if (stats.effectivePeakDb > -0.1) {
                  effectivePreamp = preampDb - (stats.effectivePeakDb + 0.1);
                }
              }
              const firBuf = this.getOrBuildMinPhaseFirBuffer(freqs, gains, effectivePreamp);
              if (firBuf) {
                const stage = this.createConvolverStage(firBuf, 1.0, 0.0);
                if (stage) stages.push(stage);
              }
            }
            break;
          }

          // Equalizer APO Convolution & Spatial IR Convolver (Web Audio ConvolverNode, normalize = false)
          case "equalizer_apo_convolution":
          case "convolver": {
            const impulsePath = String(item.params?.impulsePath ?? "").trim();
            const rawDryWet = Number(
              item.params?.dryWet ?? (item.dspType === "convolver" ? 25 : 100)
            );
            const dryWetFrac = Number.isFinite(rawDryWet)
              ? Math.max(0, Math.min(1, rawDryWet / 100))
              : 1.0;

            if (dryWetFrac <= 0.001) break;

            const gainDb = Number(item.params?.gainDb ?? 0);
            const normalizePeaks = Boolean(item.params?.normalizePeaks ?? true);

            if (impulsePath) {
              const key = `path|${impulsePath}|${this.ctx.sampleRate}`;
              const cached = this.irCache.get(key);
              if (cached) {
                const effectiveDb =
                  (Number.isFinite(gainDb) ? gainDb : 0) +
                  (normalizePeaks ? -(cached.peakDb + 0.1) : 0);
                const stage = this.createConvolverStage(cached.buffer, dryWetFrac, effectiveDb);
                if (stage) stages.push(stage);
              } else if (!this.irPending.has(key) && !this.irFailed.has(key)) {
                void this.loadImpulseIntoCache(impulsePath, this.ctx.sampleRate);
              }
            } else if (item.dspType === "convolver") {
              const preset = String(item.params?.impulse ?? "studio_hall");
              const stereoWidth = Number(item.params?.stereoWidth ?? 1.0);
              const cached = this.getOrBuildSynthRoomImpulse(preset, stereoWidth);
              if (cached) {
                const stage = this.createConvolverStage(
                  cached.buffer,
                  dryWetFrac,
                  Number.isFinite(gainDb) ? gainDb : 0
                );
                if (stage) stages.push(stage);
              }
            }
            break;
          }

          // Pulse / Bass Boost
          case "pulse":
          case "bass_boost": {
            const freq = Number(item.params?.freqHz || item.params?.frequency || 60);
            const boost = Number(item.params?.boostDb || item.params?.gainDb || 3.5);
            if (Math.abs(boost) > 0.05) {
              const stage = this.createBiquadOrIirStage("LS", freq, boost, 0.7071);
              if (stage) stages.push(stage);
            }
            break;
          }

          // Treble Boost
          case "treble_boost": {
            const freq = Number(item.params?.freqHz || item.params?.frequency || 8000);
            const boost = Number(item.params?.boostDb || item.params?.gainDb || 3.0);
            if (Math.abs(boost) > 0.05) {
              const stage = this.createBiquadOrIirStage("HS", freq, boost, 0.7071);
              if (stage) stages.push(stage);
            }
            break;
          }

          // Bauer / Meier Stereo Crossfeed
          case "crossfeed_bauer": {
            const fc = Number(item.params?.cutoffHz ?? 700);
            const feedDb = Number(item.params?.feedLevelDb ?? -4.5);
            const stage = this.createCrossfeedStage(fc, feedDb);
            if (stage) stages.push(stage);
            break;
          }

          case "crossfeed_meier": {
            const lvl = Math.max(1, Math.min(5, Math.round(Number(item.params?.level ?? 3))));
            const table: Record<number, { fc: number; feedDb: number }> = {
              1: { fc: 650, feedDb: -9.5 },
              2: { fc: 700, feedDb: -7.5 },
              3: { fc: 720, feedDb: -6.0 },
              4: { fc: 750, feedDb: -4.5 },
              5: { fc: 800, feedDb: -3.0 },
            };
            const cfg = table[lvl] ?? table[3];
            const stage = this.createCrossfeedStage(cfg.fc, cfg.feedDb);
            if (stage) stages.push(stage);
            break;
          }

          case "downmix_mono": {
            const mode = String(item.params?.mode ?? "sum");
            const sumGainDb = Number(item.params?.sumGainDb ?? -3.0);
            const stage = this.createMonoDownmixStage(mode, sumGainDb);
            if (stage) stages.push(stage);
            break;
          }

          // Dynamic Range Compressor / Limiter
          case "limiter_advanced":
          case "limiter_hard":
          case "dynamic_range_compressor": {
            const comp = this.ctx.createDynamicsCompressor();
            comp.threshold.value = Number(item.params?.thresholdDb ?? (item.dspType === "limiter_hard" ? -6.0 : -0.2));
            comp.ratio.value = Number(item.params?.ratio ?? 20);
            comp.attack.value = Number(item.params?.attackMs ?? 1) / 1000;
            comp.release.value = Number(item.params?.releaseMs ?? 50) / 1000;
            this.dspChainNodes.push(comp);
            stages.push({ inNode: comp, outNode: comp });
            break;
          }

          default:
            // Native VST plugins are unavailable in Web Audio Cinema graph -> clean passthrough
            break;
        }
      }
    }

    // 3. Connect pipeline: inputNode -> [stages] -> (optional dialogueCompressor) -> globalPreamp
    let prevOut: AudioNode = this.inputNode;
    for (const stage of stages) {
      prevOut.connect(stage.inNode);
      prevOut = stage.outNode;
    }
    // Chromium DynamicsCompressorNode imposes a permanent 6 ms preDelay even at ratio=1,
    // so only connect it into the graph when Dialogue Boost is actually enabled.
    if (this.dialogueBoostEnabled) {
      prevOut.connect(this.dialogueCompressor);
    } else {
      prevOut.connect(this.globalPreamp);
    }
    if (this.outputLimiterMode === "limiter") {
      this.applyHardLimiterConfig();
    }
  }

  private estimateActiveChainPeakBoostDb(): number {
    if (!this.masterEnabled || !this.currentChain) return 0;
    let totalBoostDb = 0;
    for (const item of this.currentChain) {
      if (!item.enabled) continue;
      if (item.dspType === "equalizer_apo_param") {
        const preamp = Number(item.params?.preamp ?? 0);
        const bands = (item.params?.bands as ParametricBand[]) || [];
        let maxBand = 0;
        for (const b of bands) {
          if (
            b.enabled &&
            (b.type === "PK" || b.type === "LS" || b.type === "HS") &&
            b.gain > maxBand
          ) {
            maxBand = b.gain;
          }
        }
        totalBoostDb += Math.max(0, preamp + maxBand);
      } else if (
        item.dspType === "equalizer_apo_graphic" ||
        item.dspType === "equalizer_31" ||
        item.dspType === "equalizer_31band" ||
        item.dspType === "equalizer_18" ||
        item.dspType === "equalizer_18band"
      ) {
        const preamp = Number(item.params?.preamp ?? 0);
        const gains =
          (item.params?.graphicBands as number[]) || (item.params?.bands as number[]) || [];
        let maxG = 0;
        for (const g of gains) {
          if ((g ?? 0) > maxG) maxG = g ?? 0;
        }
        totalBoostDb += Math.max(0, preamp + maxG);
      } else if (
        item.dspType === "pulse" ||
        item.dspType === "bass_boost" ||
        item.dspType === "treble_boost"
      ) {
        totalBoostDb += Math.max(0, Number(item.params?.boostDb || item.params?.gainDb || 0));
      }
    }
    return totalBoostDb;
  }

  private dbToLinear(db: number): number {
    return Math.pow(10, db / 20);
  }

  private applyHardLimiterConfig(): void {
    if (!this.ctx || !this.hardLimiter) return;
    const now = this.ctx.currentTime;
    const thresh = Math.max(-24, Math.min(this.hardLimiterThresholdDb, 0));
    this.hardLimiter.threshold.setTargetAtTime(thresh, now, 0.01);
    const heavyDuty = this.currentPreampDb + this.estimateActiveChainPeakBoostDb() > 6;
    this.hardLimiter.knee.setValueAtTime(heavyDuty ? 6 : 0, now);
    this.hardLimiter.ratio.setValueAtTime(heavyDuty ? 20 : 50, now);
    this.hardLimiter.attack.setValueAtTime(heavyDuty ? 0.003 : 0.0005, now);
    this.hardLimiter.release.setValueAtTime(heavyDuty ? 0.22 : 0.05, now);
  }

  private applyOutputLimiterRouting(): void {
    if (!this.ctx || !this.outputGain) return;
    try {
      this.outputGain.disconnect();
    } catch {}
    try {
      this.softClipPreGain?.disconnect();
    } catch {}
    try {
      this.softClipShaper?.disconnect();
    } catch {}
    try {
      this.hardLimiter?.disconnect();
    } catch {}
    try {
      this.safetyWorkletNode?.disconnect();
    } catch {}

    const modeCode =
      this.outputLimiterMode === "soft_clip" ? 1 : this.outputLimiterMode === "limiter" ? 2 : 0;
    const threshDb =
      this.outputLimiterMode === "limiter"
        ? Math.max(-24, Math.min(this.hardLimiterThresholdDb, 0))
        : 0;
    const ceiling = Math.min(1.0, Math.pow(10, threshDb / 20));

    if (this.safetyWorkletReady && this.safetyWorkletNode) {
      this.safetyWorkletNode.port.postMessage({ mode: modeCode, ceiling });
      if (modeCode === 0) {
        this.outputGain.connect(this.ctx.destination);
      } else {
        this.outputGain.connect(this.safetyWorkletNode);
        this.safetyWorkletNode.connect(this.ctx.destination);
      }
      return;
    }

    if (this.outputLimiterMode === "soft_clip" && this.softClipPreGain && this.softClipShaper) {
      this.outputGain.connect(this.softClipPreGain);
      this.softClipPreGain.connect(this.softClipShaper);
      this.softClipShaper.connect(this.ctx.destination);
    } else if (this.outputLimiterMode === "limiter" && this.hardLimiter) {
      this.applyHardLimiterConfig();
      this.outputGain.connect(this.hardLimiter);
      this.hardLimiter.connect(this.ctx.destination);
    } else {
      // Off (foobar2000 default): pure 32-bit float direct to Windows audio engine
      this.outputGain.connect(this.ctx.destination);
    }
  }

  public setDialogueBoost(enabled: boolean): void {
    const changed = this.dialogueBoostEnabled !== enabled;
    this.dialogueBoostEnabled = enabled;
    if (this.ctx && this.dialogueCompressor && this.dialogueMakeup) {
      if (enabled) {
        // Chromium DynamicsCompressor already applies perceptual makeup gain
        // ((1/Saturate(1,k))^0.6); avoid stacking +6 dB on top to prevent 0 dBFS clipping.
        this.dialogueCompressor.threshold.setTargetAtTime(-20, this.ctx.currentTime, 0.05);
        this.dialogueCompressor.knee.setTargetAtTime(24, this.ctx.currentTime, 0.05);
        this.dialogueCompressor.ratio.setTargetAtTime(4, this.ctx.currentTime, 0.05);
        this.dialogueMakeup.gain.setTargetAtTime(1.0, this.ctx.currentTime, 0.05);
      } else {
        this.dialogueCompressor.threshold.setTargetAtTime(0, this.ctx.currentTime, 0.05);
        this.dialogueCompressor.ratio.setTargetAtTime(1, this.ctx.currentTime, 0.05);
        this.dialogueMakeup.gain.setTargetAtTime(1.0, this.ctx.currentTime, 0.05);
      }
    }
    if (changed) {
      this.rebuildChain();
    }
  }

  public setOutputLimiter(mode: OutputLimiterMode, thresholdDb: number = 0): void {
    this.outputLimiterMode = mode;
    this.hardLimiterThresholdDb = thresholdDb;
    this.applyOutputLimiterRouting();
  }

  /** Global DSP-chain preamp, independent of any loaded EQ profile's own `Preamp:` value. */
  public setPreampDb(db: number): void {
    this.currentPreampDb = Math.max(-20, Math.min(db, 20));
    if (this.ctx && this.globalPreamp) {
      this.globalPreamp.gain.setTargetAtTime(this.dbToLinear(this.currentPreampDb), this.ctx.currentTime, 0.02);
    }
    if (this.outputLimiterMode === "limiter") {
      this.applyHardLimiterConfig();
    }
  }

  public getPreampDb(): number {
    return this.currentPreampDb;
  }

  /** User volume, 0..1.0 — attenuation only, downstream of limiter. */
  public setVolume(volume: number): void {
    this.currentVolume = Math.max(0, Math.min(volume, 1.0));
    if (this.ctx && this.outputGain) {
      if (this.currentVolume <= 0.0001) {
        try {
          this.outputGain.gain.cancelScheduledValues(this.ctx.currentTime);
          this.outputGain.gain.setValueAtTime(0, this.ctx.currentTime);
          this.outputGain.gain.value = 0;
        } catch {
          this.outputGain.gain.value = 0;
        }
      } else {
        try {
          this.outputGain.gain.setTargetAtTime(this.currentVolume, this.ctx.currentTime, 0.01);
        } catch {
          this.outputGain.gain.value = this.currentVolume;
        }
      }
    }
  }

  public async resume(): Promise<void> {
    if (this.ctx && this.ctx.state === "suspended") {
      try {
        await this.ctx.resume();
      } catch (e) {
        console.warn("AudioContext resume failed:", e);
      }
    }
  }
}
