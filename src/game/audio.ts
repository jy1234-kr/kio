// Exact sprite offsets from client/src/audio.json

export type SoundName = 'event' | 'loss' | 'music' | 'pain' | 'ping' | 'success';

interface AudioSprite {
  music: boolean;
  start: number;
  looping: boolean;
  loop_start: number | null;
  duration: number;
}

const SPRITES: Record<SoundName, AudioSprite> = {
  event: { music: false, start: 0.0, looping: false, loop_start: null, duration: 0.499229 },
  loss: { music: false, start: 0.999229, looping: false, loop_start: null, duration: 3.0431974 },
  music: { music: true, start: 4.542426, looping: true, loop_start: 35.261425, duration: 168.95462 },
  pain: { music: false, start: 173.99706, looping: false, loop_start: null, duration: 3.4554195 },
  ping: { music: false, start: 177.95247, looping: false, loop_start: null, duration: 0.62984127 },
  success: { music: false, start: 179.0823, looping: false, loop_start: null, duration: 4.9052153 },
};

class KiometAudio {
  private ctx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private loading = false;
  private musicSource: AudioBufferSourceNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  public sfxEnabled = true;
  public musicEnabled = false;

  public async ensureLoaded(): Promise<void> {
    if (this.buffer || this.loading) return;
    this.loading = true;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = 0.25;
      this.musicGain.connect(this.ctx.destination);
      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = 0.45;
      this.sfxGain.connect(this.ctx.destination);

      const res = await fetch('/data/audio.mp3');
      if (!res.ok) return;
      const arr = await res.arrayBuffer();
      this.buffer = await this.ctx.decodeAudioData(arr);
      if (this.musicEnabled) this.startMusic();
    } catch {
      // Audio decode failed or blocked — fail silently
    } finally {
      this.loading = false;
    }
  }

  public unlock(): void {
    if (!this.ctx) {
      void this.ensureLoaded();
    } else if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public play(name: SoundName): void {
    if (name === 'music') {
      this.startMusic();
      return;
    }
    if (!this.sfxEnabled || !this.ctx || !this.buffer || !this.sfxGain) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    const s = SPRITES[name];
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.sfxGain);
    src.start(0, s.start, s.duration);
  }

  public startMusic(): void {
    if (!this.ctx || !this.buffer || !this.musicGain) return;
    this.stopMusic();
    const s = SPRITES.music;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.loop = true;
    src.loopStart = s.loop_start ?? s.start;
    src.loopEnd = s.start + s.duration;
    src.connect(this.musicGain);
    src.start(0, s.start);
    this.musicSource = src;
  }

  public stopMusic(): void {
    if (this.musicSource) {
      try {
        this.musicSource.stop();
      } catch {
        // Already stopped
      }
      this.musicSource = null;
    }
  }

  public setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    if (enabled) {
      this.unlock();
      this.startMusic();
    } else {
      this.stopMusic();
    }
  }

  public setSfxEnabled(enabled: boolean): void {
    this.sfxEnabled = enabled;
    if (enabled) this.unlock();
  }
}

export const audio = new KiometAudio();
