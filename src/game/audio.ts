import type { GameSettings } from "./types";

type SoundName = "jump" | "land" | "step" | "switch" | "door" | "loop" | "death" | "win" | "ui" | "pickup" | "throw";

class GameAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private ambient: OscillatorNode[] = [];
  private settings: GameSettings | null = null;

  configure(settings: GameSettings) {
    this.settings = settings;
    if (this.master && this.context) {
      this.master.gain.setTargetAtTime(settings.sound ? settings.volume * 0.26 : 0, this.context.currentTime, 0.03);
    }
  }

  start(settings: GameSettings) {
    this.configure(settings);
    if (!settings.sound) return;
    if (!this.context) {
      this.context = new AudioContext();
      this.master = this.context.createGain();
      this.master.gain.value = settings.volume * 0.26;
      this.master.connect(this.context.destination);
    }
    if (this.context.state === "suspended") void this.context.resume();
    if (!this.ambient.length) this.startAmbient();
  }

  stopAmbient() {
    this.ambient.forEach((node) => node.stop());
    this.ambient = [];
  }

  play(name: SoundName) {
    if (!this.context || !this.master || !this.settings?.sound) return;
    const presets: Record<SoundName, [number, number, number, OscillatorType, number]> = {
      jump: [170, 320, 0.12, "triangle", 0.18],
      land: [95, 58, 0.1, "sine", 0.2],
      step: [120, 82, 0.04, "sine", 0.06],
      switch: [360, 740, 0.16, "sine", 0.18],
      door: [72, 118, 0.28, "sawtooth", 0.12],
      loop: [620, 82, 0.5, "sine", 0.2],
      death: [180, 42, 0.42, "sawtooth", 0.2],
      win: [330, 880, 0.55, "triangle", 0.18],
      ui: [260, 340, 0.06, "sine", 0.1],
      pickup: [140, 290, 0.1, "triangle", 0.14],
      throw: [210, 78, 0.16, "sawtooth", 0.1],
    };
    const [from, to, duration, type, gainAmount] = presets[name];
    const now = this.context.currentTime;
    const osc = this.context.createOscillator();
    const gain = this.context.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), now + duration);
    gain.gain.setValueAtTime(gainAmount, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  private startAmbient() {
    if (!this.context || !this.master) return;
    [43, 64.5].forEach((frequency, index) => {
      const osc = this.context!.createOscillator();
      const gain = this.context!.createGain();
      osc.type = index ? "sine" : "triangle";
      osc.frequency.value = frequency;
      gain.gain.value = index ? 0.018 : 0.013;
      osc.connect(gain);
      gain.connect(this.master!);
      osc.start();
      this.ambient.push(osc);
    });
  }
}

export const gameAudio = new GameAudio();