// Continuous voice dictation with silence detection.
// Records short speech segments, detects Persian or English (or a mix) automatically on the server,
// and sends each finished segment to /api/transcribe right away. No button press needed between sentences.

export type VoiceCallbacks = {
  onLevel?: (level: number) => void;
  onText?: (text: string) => void;
  onStatus?: (status: string) => void;
  onError?: (message: string) => void;
};

function encodeWav(samples: Float32Array, sampleRate: number) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    o += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const s = String(fr.result || '');
      const i = s.indexOf(',');
      resolve(i >= 0 ? s.slice(i + 1) : s);
    };
    fr.onerror = () => reject(new Error('خواندن صدا ناموفق بود'));
    fr.readAsDataURL(blob);
  });
}

function downsample(input: Float32Array, from: number, to: number) {
  if (to >= from) return input;
  const ratio = from / to;
  const out = new Float32Array(Math.max(1, Math.floor(input.length / ratio)));
  for (let o = 0; o < out.length; o++) {
    const start = Math.floor(o * ratio);
    const end = Math.min(input.length, Math.floor((o + 1) * ratio));
    let sum = 0;
    let n = 0;
    for (let i = start; i < end; i++) {
      sum += input[i];
      n++;
    }
    out[o] = n ? sum / n : 0;
  }
  return out;
}

export class VoiceDictation {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;
  private cb: VoiceCallbacks = {};
  private active = false;

  // VAD state
  private floor = 0.012;
  private speaking = false;
  private speechChunks: Float32Array[] = [];
  private speechSamples = 0;
  private silenceMs = 0;
  private sending = 0;
  private preroll: Float32Array[] = [];
  private prerollSamples = 0;
  private voicedMs = 0;
  private chain: Promise<void> = Promise.resolve();

  get running() {
    return this.active;
  }

  async start(cb: VoiceCallbacks) {
    if (this.active) return;
    this.cb = cb;
    this.cb.onStatus?.('در حال اتصال به میکروفون…');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      this.cb.onError?.('دسترسی به میکروفون داده نشد. اجازه میکروفون را فعال کنید.');
      return;
    }
    this.stream = stream;
    const AC: typeof AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext;
    const ctx = new AC();
    this.ctx = ctx;
    const source = ctx.createMediaStreamSource(stream);
    this.source = source;
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    this.processor = processor;
    const sink = ctx.createGain();
    sink.gain.value = 0;
    this.sink = sink;
    source.connect(processor);
    processor.connect(sink);
    sink.connect(ctx.destination);

    const inRate = ctx.sampleRate;
    const outRate = 16000;
    this.active = true;
    this.speaking = false;
    this.speechChunks = [];
    this.speechSamples = 0;
    this.silenceMs = 0;
    this.preroll = [];
    this.prerollSamples = 0;
    this.floor = 0.012;
    try {
      await ctx.resume();
    } catch {}
    this.cb.onStatus?.('گوش می‌دهم… فارسی یا انگلیسی حرف بزن');

    processor.onaudioprocess = (ev) => {
      if (!this.active) return;
      const data = ev.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const rms = Math.sqrt(sum / data.length);
      const level = Math.min(1, rms * 14);
      this.cb.onLevel?.(level);

      const threshold = Math.max(0.01, this.floor * 2.4);
      const frameMs = (data.length / inRate) * 1000;

      if (rms > threshold) {
        if (!this.speaking) {
          this.speaking = true;
          // Start with a short pre-roll so the first syllable is not cut off.
          this.speechChunks = this.preroll.slice();
          this.speechSamples = this.prerollSamples;
          this.preroll = [];
          this.prerollSamples = 0;
          this.silenceMs = 0;
          this.voicedMs = 0;
        }
        this.speechChunks.push(new Float32Array(data));
        this.speechSamples += data.length;
        this.voicedMs += frameMs;
        this.silenceMs = 0;
        // Hard limit per segment (~15s) so long speech is split.
        if (this.speechSamples / inRate > 15) {
          this.flushSegment(inRate, outRate);
        }
      } else {
        // Slowly learn background noise while quiet.
        this.floor = this.floor * 0.97 + rms * 0.03;
        if (this.speaking) {
          this.silenceMs += frameMs;
          // Keep a little trailing audio for natural endings.
          if (this.silenceMs < 420) {
            this.speechChunks.push(new Float32Array(data));
            this.speechSamples += data.length;
          }
          if (this.silenceMs >= 560) {
            this.flushSegment(inRate, outRate);
          }
        } else {
          // Remember the last ~300 ms of quiet audio.
          this.preroll.push(new Float32Array(data));
          this.prerollSamples += data.length;
          while (this.prerollSamples > inRate * 0.3 && this.preroll.length > 1) {
            const drop = this.preroll.shift()!;
            this.prerollSamples -= drop.length;
          }
        }
      }
    };
  }

  private flushSegment(inRate: number, outRate: number) {
    const chunks = this.speechChunks;
    const total = this.speechSamples;
    this.speaking = false;
    this.speechChunks = [];
    this.speechSamples = 0;
    this.silenceMs = 0;
    const voiced = this.voicedMs;
    this.voicedMs = 0;
    const seconds = total / inRate;
    if (seconds < 0.35 || voiced < 280 || !chunks.length) return;
    const pad = Math.round(inRate * 0.12);
    const merged = new Float32Array(total + pad * 2);
    let off = pad;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.length;
    }
    const pcm = downsample(merged, inRate, outRate);
    const wav = encodeWav(pcm, outRate);
    this.sending++;
    this.cb.onStatus?.('در حال تبدیل صدا به متن…');
    this.chain = this.chain.then(async () => {
      try {
        const audioBase64 = await blobToBase64(wav);
        const res = await fetch('/api/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ audioBase64, mime: 'audio/wav' }),
        });
        const j = await res.json();
        if (j.ok && j.text) {
          this.cb.onText?.(String(j.text).trim());
          this.cb.onError?.('');
        } else if (j.ok) {
          // Heard only noise: keep listening without an error.
          this.cb.onError?.('');
        } else if (j.error) {
          this.cb.onError?.(String(j.error));
        }
      } catch {
        this.cb.onError?.('خطا در تبدیل صدا به متن.');
      } finally {
        this.sending = Math.max(0, this.sending - 1);
        if (this.active && this.sending === 0) this.cb.onStatus?.('گوش می‌دهم…');
      }
    });
  }

  async stop() {
    if (!this.active && !this.stream) return;
    // Send the last pending speech segment before shutting down.
    try {
      if (this.speaking && this.ctx) {
        const inRate = this.ctx.sampleRate;
        this.flushSegment(inRate, 16000);
      }
    } catch {}
    this.active = false;
    try {
      if (this.processor) {
        this.processor.onaudioprocess = null as any;
        this.processor.disconnect();
      }
      this.source?.disconnect();
      this.sink?.disconnect();
      await this.ctx?.close();
    } catch {}
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.ctx = null;
    this.processor = null;
    this.source = null;
    this.sink = null;
    this.cb.onLevel?.(0);
    await this.chain.catch(() => {});
  }
}
