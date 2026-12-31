/**
 * Explicit, per-file corrections. Applied exactly once to an exclusively owned
 * decode, before caching. A shared file cannot have different settings by zone.
 */
export interface SampleConditioning {
  dcBlock?: true;
  fadeTail?: true;
  sideGain?: number;
}

interface Pcm {
  getChannelData(channel: number): Float32Array;
  numberOfChannels: number;
  length: number;
  sampleRate: number;
}

export function validConditioning(value: SampleConditioning): boolean {
  return !!value && typeof value === 'object'
    && Object.keys(value).length > 0
    && Object.keys(value).every(key => ['dcBlock', 'fadeTail', 'sideGain'].includes(key))
    && (value.dcBlock === undefined || value.dcBlock === true)
    && (value.fadeTail === undefined || value.fadeTail === true)
    && (value.sideGain === undefined || (
      Number.isFinite(value.sideGain) && value.sideGain >= 0.4 && value.sideGain < 1
    ));
}

export function conditionSample(audio: Pcm, settings?: SampleConditioning): void {
  if (settings === undefined) return;
  if (!validConditioning(settings)) throw new Error('Invalid sample conditioning');
  if (settings.sideGain !== undefined) {
    if (audio.numberOfChannels !== 2) throw new Error('Side gain requires a stereo recording');
    // The two outputs still sum to the original mono waveform. Only the
    // out-of-phase difference is reduced. Retain both microphone signals.
    const left = audio.getChannelData(0);
    const right = audio.getChannelData(1);
    for (let i = 0; i < audio.length; i++) {
      const mid = (left[i] + right[i]) * 0.5;
      const side = (left[i] - right[i]) * 0.5 * settings.sideGain;
      left[i] = mid + side;
      right[i] = mid - side;
    }
  }
  for (let ch = 0; ch < audio.numberOfChannels; ch++) {
    const data = audio.getChannelData(ch);
    if (settings.dcBlock) {
      // One-pole high pass at 15 Hz. Initialize from silence so codec padding
      // stays silent rather than subtracting a constant from the whole file.
      const coefficient = 1 - Math.exp(-2 * Math.PI * 15 / audio.sampleRate);
      let dc = 0;
      for (let i = 0; i < audio.length; i++) {
        const ac = data[i] - dc;
        dc += coefficient * ac;
        data[i] = ac;
      }
    }
    if (settings.fadeTail) {
      // A short cosine release into digital silence prevents a step at EOF.
      const frames = Math.min(Math.round(audio.sampleRate * 0.05), Math.floor(data.length / 4));
      const fade = Math.ceil(frames * 0.75);
      for (let i = 0; i < frames; i++) {
        data[data.length - frames + i] *= i < fade ? 0.5 * (1 + Math.cos(Math.PI * i / fade)) : 0;
      }
    }
  }
}
