import { SOUND_KEY, bellDue, gullGap, hourIndex, panFor, soundLevels, type SoundInput, type SoundLevels } from "@/lib/townSound";

/**
 * The sound of the town, made on the spot with the Web Audio API: no recordings, nothing downloaded. It is OFF until the visitor asks for it,
 * and the audio context is only ever created inside that click (or, for someone who had it on last time, the first tap or key press on the
 * page). What it plays follows the picture: the sea gets louder toward the shore and with the surf, wind with height and weather, rain with the
 * rain, gulls by day near the water, a murmur where people are out, the pub when somebody is in it, a bus when one is near, and the chapel
 * bell on the hour. The numbers come from the pure functions in lib/townSound.ts; this file only turns them into gains.
 */

/** What the scene tells the sound about the moment, a few times a second. */
export interface SoundFeed {
  input: SoundInput;
  /** the way the listener faces on the ground (the direction from the camera to what it looks at) */
  fx: number;
  fz: number;
  /** the nearest running bus (only meaningful when `input.busMoving` or `input.busDist` is finite) */
  busX: number;
  busZ: number;
  /** how many steps the walker has taken (-1 when nobody is being walked with) */
  stride: number;
  /** is the ground wet underfoot */
  wet: boolean;
}

export type SoundState = "off" | "armed" | "on";

interface Gains {
  sea: GainNode;
  surf: GainNode;
  wind: GainNode;
  windBand: BiquadFilterNode;
  rainHiss: GainNode;
  rainPatter: GainNode;
  murmur: GainNode;
  murmurTone: BiquadFilterNode;
  pub: GainNode;
  bus: GainNode;
  busPan: StereoPannerNode | null;
  bell: GainNode;
  bellPan: StereoPannerNode | null;
  gull: GainNode;
  clink: GainNode;
  foot: GainNode;
}

const AudioCtor = (): typeof AudioContext | null => {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
};

function saveSoundChoice(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? "1" : "0");
  } catch {
    /* storage can be blocked; the choice then simply lasts until the page closes */
  }
}

const BELL_PARTIALS = [
  { r: 0.5, g: 0.5, d: 4.2 },
  { r: 1, g: 1, d: 3.4 },
  { r: 1.2, g: 0.62, d: 2.8 },
  { r: 1.5, g: 0.34, d: 2.2 },
  { r: 2, g: 0.3, d: 1.6 },
  { r: 2.5, g: 0.17, d: 1.1 },
  { r: 3.1, g: 0.1, d: 0.8 },
  { r: 4.1, g: 0.06, d: 0.55 },
];
const BELL_BASE_HZ = 330;
const BELL_GAP = 2.7;
/** how often the levels are recomputed from the scene, in seconds */
const EVERY = 0.25;

export class TownSound {
  private ctx: AudioContext | null = null;
  private g: Gains | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private want = false;
  private armed = false;
  private enabled = false;
  private stopped = false;
  private disposed = false;
  private fadeOff = 0;
  private lastCompute = -1e9;
  private lastLevels: SoundLevels | null = null;
  private nextGull = 0;
  private nextClink = 0;
  private struck: number;
  private prevMs: number;
  private lastStride = -1;
  private feed: SoundFeed | null = null;
  /** counters for the test hooks: what has actually been sounded */
  private counts = { bells: 0, gulls: 0, steps: 0, clinks: 0 };
  private lastBellAt = 0;

  constructor(private readonly provide: () => SoundFeed, private readonly now: () => number, private readonly onState: (s: SoundState) => void = () => {}, private readonly reduced = false) {
    this.prevMs = now();
    this.struck = hourIndex(this.prevMs);
  }

  /** "off", waiting for the first tap ("armed"), or making sound. */
  get state(): SoundState {
    return this.enabled ? "on" : this.armed ? "armed" : "off";
  }

  // ---------- the visitor's choice ----------

  /** The speaker button. Must be called from the click itself: that is the only place the audio context is made. */
  toggle(): SoundState {
    if (this.disposed) return "off";
    if (this.enabled || this.armed) this.turnOff();
    else this.turnOn();
    return this.state;
  }

  /** For someone who had the sound on last time: wait for their first tap or key press, then start. Nothing is created until then. */
  arm() {
    if (this.disposed || this.enabled || this.armed) return;
    this.want = true;
    this.armed = true;
    for (const ev of GESTURES) document.addEventListener(ev, this.onGesture, true);
    this.onState(this.state);
  }

  private onGesture = (e: Event) => {
    // an Escape press is the visitor leaving something, not asking for sound
    if (e.type === "keydown" && (e as KeyboardEvent).key === "Escape") return;
    // a press on the speaker button itself is the button's own business (it may be switching the sound OFF)
    const el = e.target as Element | null;
    if (el && typeof el.closest === "function" && el.closest("[data-town-sound]")) return;
    this.disarm();
    if (this.want && !this.enabled) this.turnOn(false);
  };

  private disarm() {
    for (const ev of GESTURES) document.removeEventListener(ev, this.onGesture, true);
    this.armed = false;
  }

  private turnOn(save = true) {
    this.want = true;
    if (save) saveSoundChoice(true);
    this.disarm();
    if (!this.ensure()) {
      this.want = false;
      this.onState(this.state);
      return;
    }
    const ctx = this.ctx!;
    this.enabled = true;
    clearTimeout(this.fadeOff);
    if (ctx.state === "suspended" && !this.stopped) void ctx.resume().catch(() => {});
    this.fade(this.lastLevels?.master ?? 0.55, 0.12);
    this.lastCompute = -1e9;
    this.onState(this.state);
  }

  private turnOff() {
    this.want = false;
    saveSoundChoice(false);
    this.disarm();
    this.enabled = false;
    this.fade(0, 0.1);
    clearTimeout(this.fadeOff);
    // once it has faded out, stop the whole context so nothing runs in the background
    this.fadeOff = window.setTimeout(() => {
      if (!this.enabled && this.ctx && this.ctx.state === "running") void this.ctx.suspend().catch(() => {});
    }, 700);
    this.onState(this.state);
  }

  // ---------- the scene's calls ----------

  /** The scene's loop stopped (hidden tab, scrolled away): quiet. */
  pause() {
    this.stopped = true;
    if (this.ctx && this.ctx.state === "running") void this.ctx.suspend().catch(() => {});
  }

  /** The scene's loop is running again. */
  resume() {
    this.stopped = false;
    if (this.enabled && this.ctx && this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
  }

  dispose() {
    this.disposed = true;
    this.disarm();
    clearTimeout(this.fadeOff);
    const ctx = this.ctx;
    this.ctx = null;
    this.g = null;
    this.master = null;
    this.enabled = false;
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {});
  }

  /** Called every frame by the scene (cheap): keeps time for the bell, and a few times a second moves the gains. */
  frame() {
    const nowMs = this.now();
    // the bell's clock is followed even while the sound is off, so turning it on mid-hour never strikes late
    const due = bellDue(nowMs, this.struck, this.prevMs);
    this.struck = due.struck;
    this.prevMs = nowMs;
    const ctx = this.ctx;
    if (!this.enabled || !ctx || !this.g || ctx.state !== "running") return;
    const t = ctx.currentTime;
    if (due.count > 0) this.strikeBell(due.count, t);
    if (t - this.lastCompute >= EVERY) {
      this.lastCompute = t;
      const f = (this.feed = this.provide());
      this.apply(f, t);
    }
    if (this.feed) this.chances(this.feed, t);
  }

  /** The walker took steps: one soft footfall for each new one. Called every frame while walking. */
  stride(n: number, wet: boolean) {
    if (n < 0) {
      this.lastStride = -1;
      return;
    }
    if (this.lastStride < 0 || Math.abs(n - this.lastStride) > 3) {
      this.lastStride = n;
      return;
    }
    if (n === this.lastStride) return;
    this.lastStride = n;
    this.footfall(wet);
  }

  /** What the sound is doing, for the page's test hook (only exposed with `?stats`). */
  levels() {
    const ctx = this.ctx;
    const lv = this.lastLevels;
    return {
      state: this.state,
      context: ctx ? ctx.state : "none",
      created: !!ctx,
      target: lv ? { ...lv } : null,
      counts: { ...this.counts },
      lastBellAt: this.lastBellAt,
      struckHour: this.struck,
    };
  }

  // ---------- the graph, built once ----------

  private ensure(): boolean {
    if (this.ctx) return true;
    const Ctor = AudioCtor();
    if (!Ctor) return false;
    let ctx: AudioContext;
    try {
      ctx = new Ctor();
    } catch {
      return false;
    }
    this.ctx = ctx;
    this.noise = this.pinkNoise(ctx, 6);
    const out = this.build(ctx);
    this.g = out;
    return true;
  }

  /** Six seconds of pink-ish noise, the raw material of the sea, wind, rain and the crowd. */
  private pinkNoise(ctx: AudioContext, seconds: number): AudioBuffer {
    const n = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    // fade the ends into each other so the loop has no click
    const f = Math.floor(ctx.sampleRate * 0.05);
    for (let i = 0; i < f; i++) {
      const k = i / f;
      d[n - f + i] = d[n - f + i] * (1 - k) + d[i] * k;
    }
    return buf;
  }

  /** Sparse little clicks that fall quickly: raindrops on a pavement, once band-passed. */
  private patterBuffer(ctx: AudioContext): AudioBuffer {
    const seconds = 2.5;
    const n = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    const drops = Math.floor(seconds * 170);
    for (let k = 0; k < drops; k++) {
      const at = Math.floor(Math.random() * (n - 400));
      const amp = 0.25 + Math.random() * 0.75;
      const len = 40 + Math.floor(Math.random() * 160);
      for (let i = 0; i < len; i++) d[at + i] += (Math.random() * 2 - 1) * amp * Math.exp(-i / (len * 0.28));
    }
    return buf;
  }

  private loop(ctx: AudioContext, buf: AudioBuffer): AudioBufferSourceNode {
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.start(0, Math.random() * (buf.duration - 0.1));
    return s;
  }

  private filter(ctx: AudioContext, type: BiquadFilterType, freq: number, q = 0.7): BiquadFilterNode {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  }

  private gain(ctx: AudioContext, v: number): GainNode {
    const g = ctx.createGain();
    g.gain.value = v;
    return g;
  }

  /** A slow wobble that adds to a parameter: `depth` either side of whatever the parameter is set to. */
  private lfo(ctx: AudioContext, hz: number, depth: number, into: AudioParam) {
    const o = ctx.createOscillator();
    o.frequency.value = hz;
    const d = this.gain(ctx, depth);
    o.connect(d).connect(into);
    o.start();
  }

  private panner(ctx: AudioContext): StereoPannerNode | null {
    return typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
  }

  private build(ctx: AudioContext): Gains {
    const noise = this.noise!;
    // everything goes through a gentle limiter and one master gain, which starts at nothing and fades in
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.knee.value = 14;
    comp.ratio.value = 10;
    comp.attack.value = 0.005;
    comp.release.value = 0.3;
    const master = this.gain(ctx, 0);
    comp.connect(master).connect(ctx.destination);
    this.master = master;
    const mix = this.gain(ctx, 1);
    mix.connect(comp);

    // ---- the sea: a long wash that rises and falls, a bright crest of hiss on each swell, and a low rumble under it
    const sea = this.gain(ctx, 0);
    const swell = this.gain(ctx, 0.55);
    this.lfo(ctx, 0.085, 0.3, swell.gain);
    this.lfo(ctx, 0.21, 0.12, swell.gain);
    const wash = this.filter(ctx, "lowpass", 650, 0.3);
    this.lfo(ctx, 0.085, 260, wash.frequency);
    this.loop(ctx, noise).connect(wash).connect(swell).connect(sea);
    const crest = this.gain(ctx, 0.05);
    this.lfo(ctx, 0.085, 0.07, crest.gain);
    this.loop(ctx, noise).connect(this.filter(ctx, "bandpass", 1900, 0.6)).connect(crest).connect(sea);
    sea.connect(mix);
    const surf = this.gain(ctx, 0);
    this.loop(ctx, noise).connect(this.filter(ctx, "lowpass", 150, 0.5)).connect(surf).connect(mix);

    // ---- the wind: band-passed noise that wanders in pitch and strength
    const wind = this.gain(ctx, 0);
    const windBand = this.filter(ctx, "bandpass", 420, 0.7);
    this.lfo(ctx, 0.07, 130, windBand.frequency);
    const gust = this.gain(ctx, 0.7);
    this.lfo(ctx, 0.17, 0.3, gust.gain);
    this.loop(ctx, noise).connect(windBand).connect(gust).connect(wind).connect(mix);

    // ---- the rain: a bright hiss and a duller patter of drops
    const rainHiss = this.gain(ctx, 0);
    this.loop(ctx, noise).connect(this.filter(ctx, "highpass", 3000, 0.5)).connect(rainHiss).connect(mix);
    const rainPatter = this.gain(ctx, 0);
    const patter = ctx.createBufferSource();
    patter.buffer = this.patterBuffer(ctx);
    patter.loop = true;
    patter.start();
    patter.connect(this.filter(ctx, "bandpass", 2300, 0.6)).connect(rainPatter).connect(mix);

    // ---- the town: voices a long way off are noise shaped like speech, switching on and off a few times a second
    const murmur = this.gain(ctx, 0);
    const murmurTone = this.filter(ctx, "lowpass", 3400, 0.5);
    for (const [hz, q, base, rate, depth] of [
      [480, 1.2, 0.5, 3.3, 0.35],
      [1350, 1.5, 0.24, 4.7, 0.2],
      [850, 1.0, 0.3, 2.1, 0.22],
    ] as const) {
      const a = this.gain(ctx, base);
      this.lfo(ctx, rate, depth, a.gain);
      this.loop(ctx, noise).connect(this.filter(ctx, "bandpass", hz, q)).connect(a).connect(murmurTone);
    }
    murmurTone.connect(murmur).connect(mix);

    // ---- the pub: lower, warmer, closer
    const pub = this.gain(ctx, 0);
    const pubTone = this.filter(ctx, "lowpass", 1700, 0.5);
    for (const [hz, q, base, rate, depth] of [
      [300, 0.9, 0.55, 2.1, 0.3],
      [820, 1.0, 0.3, 3.7, 0.22],
    ] as const) {
      const a = this.gain(ctx, base);
      this.lfo(ctx, rate, depth, a.gain);
      this.loop(ctx, noise).connect(this.filter(ctx, "bandpass", hz, q)).connect(a).connect(pubTone);
    }
    pubTone.connect(pub).connect(mix);
    const clink = this.gain(ctx, 0);
    clink.connect(mix);

    // ---- the bus: a low engine
    const bus = this.gain(ctx, 0);
    const busPan = this.panner(ctx);
    const engine = ctx.createOscillator();
    engine.type = "sawtooth";
    engine.frequency.value = 44;
    this.lfo(ctx, 7, 2.5, engine.frequency);
    const engineLow = this.filter(ctx, "lowpass", 170, 0.7);
    engine.connect(engineLow);
    engine.start();
    const engineNoise = this.gain(ctx, 0.6);
    this.loop(ctx, noise).connect(this.filter(ctx, "lowpass", 230, 0.5)).connect(engineNoise);
    const engineSum = this.gain(ctx, 0.5);
    engineLow.connect(engineSum);
    engineNoise.connect(engineSum);
    engineSum.connect(bus);
    if (busPan) bus.connect(busPan).connect(mix);
    else bus.connect(mix);

    // ---- the chapel bell, the gulls and the footsteps are sounded one at a time; these are their volume knobs
    const bell = this.gain(ctx, 0);
    const bellPan = this.panner(ctx);
    if (bellPan) bell.connect(bellPan).connect(mix);
    else bell.connect(mix);
    const gull = this.gain(ctx, 1);
    gull.connect(mix);
    const foot = this.gain(ctx, 0);
    foot.connect(mix);

    return { sea, surf, wind, windBand, rainHiss, rainPatter, murmur, murmurTone, pub, bus, busPan, bell, bellPan, gull, clink, foot };
  }

  // ---------- following the levels ----------

  private fade(to: number, tc: number) {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(to, t, tc);
  }

  private apply(f: SoundFeed, t: number) {
    const g = this.g;
    if (!g) return;
    const lv = soundLevels(f.input);
    this.lastLevels = lv;
    const i = f.input;
    const to = (p: AudioParam, v: number, tc = 0.35) => p.setTargetAtTime(v, t, tc);
    to(this.master!.gain, lv.master, 0.12);
    to(g.sea.gain, lv.sea);
    to(g.surf.gain, lv.surf);
    to(g.wind.gain, lv.wind);
    // a stronger wind has a higher voice, and the night lowers everything a little
    to(g.windBand.frequency, 300 + 650 * Math.min(1, i.wind) - 80 * lv.night, 0.6);
    to(g.rainHiss.gain, lv.rainHiss);
    to(g.rainPatter.gain, lv.rainPatter);
    to(g.murmur.gain, lv.murmur);
    to(g.murmurTone.frequency, 3400 - 1900 * lv.night, 0.8);
    to(g.pub.gain, lv.pub);
    to(g.bus.gain, lv.bus, 0.5);
    to(g.bell.gain, lv.bell, 0.5);
    if (g.busPan) to(g.busPan.pan, panFor(i.earX, i.earZ, f.busX, f.busZ, f.fx, f.fz), 0.5);
    // the chapel is where the map puts it: its bell comes from that side
    if (g.bellPan) to(g.bellPan.pan, panFor(i.earX, i.earZ, -94, -64, f.fx, f.fz), 0.5);
    to(g.foot.gain, f.stride >= 0 ? 0.5 : 0, 0.2);
  }

  /** Things that happen now and then, not all the time: a gull's cry, a glass in the pub. */
  private chances(f: SoundFeed, t: number) {
    const lv = this.lastLevels;
    const g = this.g;
    const ctx = this.ctx;
    if (!lv || !g || !ctx) return;
    if (t >= this.nextGull) {
      this.nextGull = t + gullGap(Math.random(), lv.gulls);
      if (lv.gulls > 0.04 && !this.reduced) this.gullCall(t + 0.05, lv.gullGain, (Math.random() * 2 - 1) * 0.8);
    }
    if (t >= this.nextClink) {
      this.nextClink = t + 5 + Math.random() * 16;
      if (lv.pub > 0.04) this.clinkSound(t + 0.02, lv.pub);
    }
  }

  // ---------- one-off sounds ----------

  private gullCall(t: number, vol: number, pan: number) {
    const ctx = this.ctx;
    const g = this.g;
    if (!ctx || !g) return;
    this.counts.gulls++;
    const notes = 2 + (Math.random() < 0.55 ? 1 : 0);
    const base = 1350 + Math.random() * 350;
    const p = this.panner(ctx);
    const out = this.gain(ctx, vol);
    if (p) {
      p.pan.value = pan;
      out.connect(p).connect(g.gull);
    } else out.connect(g.gull);
    let at = t;
    for (let k = 0; k < notes; k++) {
      const len = 0.2 + Math.random() * 0.12;
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      const top = base * (1.35 + Math.random() * 0.25) * (1 - 0.07 * k);
      o.frequency.setValueAtTime(base * 0.9, at);
      o.frequency.exponentialRampToValueAtTime(top, at + len * 0.4);
      o.frequency.exponentialRampToValueAtTime(base * 0.8, at + len);
      const band = this.filter(ctx, "bandpass", 2000, 2.2);
      const trem = this.gain(ctx, 0.55);
      const tremOsc = ctx.createOscillator();
      tremOsc.frequency.value = 28 + Math.random() * 16;
      const tremDepth = this.gain(ctx, 0.4);
      tremOsc.connect(tremDepth).connect(trem.gain);
      const env = this.gain(ctx, 0);
      env.gain.setValueAtTime(0, at);
      env.gain.linearRampToValueAtTime(1, at + 0.03);
      env.gain.exponentialRampToValueAtTime(0.001, at + len);
      o.connect(band).connect(trem).connect(env).connect(out);
      o.start(at);
      tremOsc.start(at);
      o.stop(at + len + 0.05);
      tremOsc.stop(at + len + 0.05);
      at += len * 0.95 + 0.05;
    }
  }

  private clinkSound(t: number, vol: number) {
    const ctx = this.ctx;
    const g = this.g;
    if (!ctx || !g) return;
    this.counts.clinks++;
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.value = 2300 + Math.random() * 900;
    const env = this.gain(ctx, 0);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(Math.min(0.5, vol), t + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0005, t + 0.22);
    o.connect(env).connect(g.clink);
    g.clink.gain.setTargetAtTime(1, t, 0.01);
    o.start(t);
    o.stop(t + 0.25);
  }

  private strikeBell(count: number, t: number) {
    const ctx = this.ctx;
    const g = this.g;
    if (!ctx || !g) return;
    this.lastBellAt = Date.now();
    for (let n = 0; n < count; n++) {
      const at = t + 0.05 + n * BELL_GAP;
      this.counts.bells++;
      for (const p of BELL_PARTIALS) {
        const o = ctx.createOscillator();
        o.type = "sine";
        // each strike is a hair different, as a real bell's is
        o.frequency.value = BELL_BASE_HZ * p.r * (1 + (Math.random() - 0.5) * 0.004);
        const env = this.gain(ctx, 0);
        env.gain.setValueAtTime(0, at);
        env.gain.linearRampToValueAtTime(p.g * 0.5, at + 0.004);
        env.gain.exponentialRampToValueAtTime(0.0004, at + p.d);
        o.connect(env).connect(g.bell);
        o.start(at);
        o.stop(at + p.d + 0.1);
      }
    }
  }

  private footfall(wet: boolean) {
    const ctx = this.ctx;
    const g = this.g;
    const noise = this.noise;
    if (!this.enabled || !ctx || !g || !noise || ctx.state !== "running") return;
    this.counts.steps++;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = noise;
    const f = this.filter(ctx, wet ? "bandpass" : "lowpass", wet ? 1400 + Math.random() * 500 : 650 + Math.random() * 450, wet ? 0.8 : 0.6);
    const env = this.gain(ctx, 0);
    const v = (0.5 + Math.random() * 0.4) * (wet ? 0.8 : 1);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(v, t + 0.006);
    env.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    s.connect(f).connect(env).connect(g.foot);
    s.start(t, Math.random() * 4);
    s.stop(t + 0.12);
  }
}

/** The presses and taps that count as the visitor's first move on the page (a key press other than Escape; checked in the handler). */
const GESTURES = ["pointerdown", "pointerup", "touchend", "keydown", "click"] as const;
