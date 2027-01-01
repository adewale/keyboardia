import { OfflineAudioContext } from 'node-web-audio-api';
import { dbToGain } from '../src/audio/sample-selection';

/** Measure the delivered mapping gain on PCM independently of receipt arithmetic. */
export async function renderSampleGain(audio: AudioBuffer, gainDb: number) {
  const context = new OfflineAudioContext(audio.numberOfChannels, audio.length, audio.sampleRate);
  const source = context.createBufferSource();
  source.buffer = audio;
  const gain = context.createGain();
  gain.gain.value = dbToGain(gainDb);
  source.connect(gain);
  gain.connect(context.destination);
  source.start();
  return context.startRendering();
}
