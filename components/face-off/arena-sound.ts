/**
 * The arena's sound, synthesised with WebAudio. Browser only.
 *
 * No files: nothing to download, nothing to licence, and not a music bed —
 * a tick, a scan, the lights going down, two impacts, a slam, the tape
 * ticking in, and a low room tone under it. On a phone that honours it, the
 * silent switch silences it (an "ambient" audio session), and there is a mute
 * that is remembered on the phone.
 */
import type { Beat } from "@/lib/hologram";

const MUTE_KEY = "eventiq-arena-muted";

export function rememberedMute(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

export class ArenaSound {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private room: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
  private muted: boolean;

  constructor() {
    this.muted = rememberedMute();
  }

  /** Called from a tap: browsers only let sound start from one. */
  unlock() {
    try {
      if (!this.context) {
        const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
        if (session) session.type = "ambient";
        const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Context) return;
        this.context = new Context();
        this.master = this.context.createGain();
        this.master.gain.value = this.muted ? 0 : 0.8;
        const compressor = this.context.createDynamicsCompressor();
        this.master.connect(compressor).connect(this.context.destination);
        const length = this.context.sampleRate * 2;
        this.noise = this.context.createBuffer(1, length, this.context.sampleRate);
        const data = this.noise.getChannelData(0);
        for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
      }
      if (this.context.state === "suspended") void this.context.resume();
    } catch {
      this.context = null;
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    try {
      localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
    } catch {
      // A phone that will not remember it just asks again next time.
    }
    if (this.master && this.context) this.master.gain.setTargetAtTime(muted ? 0 : 0.8, this.context.currentTime, 0.05);
  }

  get isMuted() {
    return this.muted;
  }

  private ready(): { c: AudioContext; out: GainNode } | null {
    if (!this.context || !this.master || this.context.state !== "running" || this.muted) return null;
    return { c: this.context, out: this.master };
  }

  private tone(type: OscillatorType, from: number, to: number, start: number, length: number, level: number, out: AudioNode) {
    const c = this.context!;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(to, 1), start + length);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + Math.min(0.01, length / 4));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    osc.connect(gain).connect(out);
    osc.start(start);
    osc.stop(start + length + 0.02);
  }

  private hiss(start: number, length: number, level: number, filter: BiquadFilterType, from: number, to: number, out: AudioNode, attack = 0.005) {
    const c = this.context!;
    const source = c.createBufferSource();
    source.buffer = this.noise;
    const band = c.createBiquadFilter();
    band.type = filter;
    band.frequency.setValueAtTime(from, start);
    band.frequency.exponentialRampToValueAtTime(to, start + length);
    band.Q.value = filter === "bandpass" ? 3 : 0.7;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    source.connect(band).connect(gain).connect(out);
    source.start(start, Math.random());
    source.stop(start + length + 0.05);
  }

  play(beat: Beat) {
    const ready = this.ready();
    if (!ready) return;
    const { c, out } = ready;
    const t = c.currentTime + 0.01;
    switch (beat) {
      case "lock":
        this.tone("square", 1900, 1500, t, 0.05, 0.12, out);
        this.tone("square", 2400, 2000, t + 0.07, 0.05, 0.1, out);
        break;
      case "scan":
        this.tone("sine", 500, 2600, t, 0.4, 0.08, out);
        break;
      case "lightsDown":
        this.tone("sine", 95, 32, t, 1.1, 0.55, out);
        this.hiss(t, 0.9, 0.08, "lowpass", 900, 120, out, 0.05);
        break;
      case "riser":
        this.hiss(t, 1.2, 0.12, "bandpass", 250, 3500, out, 1.0);
        this.tone("sawtooth", 110, 440, t, 1.2, 0.035, out);
        break;
      case "red":
      case "blue": {
        const pitch = beat === "red" ? 1 : 1.12;
        this.tone("sine", 140 * pitch, 38, t, 0.45, 0.8, out);
        this.hiss(t, 0.18, 0.35, "highpass", 2500, 600, out);
        this.tone("sawtooth", 2400 * pitch, 160, t, 0.22, 0.06, out);
        break;
      }
      case "slam":
        this.tone("sine", 120, 30, t, 0.6, 0.9, out);
        for (const [f, level] of [[220, 0.12], [347, 0.1], [563, 0.08], [891, 0.06], [1420, 0.05], [2210, 0.03]] as const) {
          this.tone("sine", f, f * 0.98, t, 0.9, level, out);
        }
        this.hiss(t, 0.3, 0.3, "highpass", 3000, 1200, out);
        break;
      case "tick":
        this.tone("square", 1300, 1250, t, 0.035, 0.07, out);
        break;
      case "versus":
        this.hiss(t, 0.7, 0.1, "highpass", 6000, 3000, out, 0.02);
        this.tone("sine", 2900, 2950, t, 0.8, 0.05, out);
        this.tone("sine", 1460, 1470, t, 0.8, 0.04, out);
        this.startRoom();
        break;
    }
  }

  /** The low room tone under the idle loop. */
  private startRoom() {
    const ready = this.ready();
    if (!ready || this.room) return;
    const { c, out } = ready;
    const source = c.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    const filter = c.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 220;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, c.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.05, c.currentTime + 1.5);
    source.connect(filter).connect(gain).connect(out);
    source.start();
    this.room = { source, gain };
  }

  /** Quiet the room tone, as the entrance starts again or the stage is lost. */
  hush() {
    if (!this.room || !this.context) return;
    const { source, gain } = this.room;
    gain.gain.setTargetAtTime(0.0001, this.context.currentTime, 0.2);
    source.stop(this.context.currentTime + 1);
    this.room = null;
  }

  dispose() {
    this.hush();
    void this.context?.close().catch(() => {});
    this.context = null;
  }
}
