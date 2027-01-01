/** Clock-synchronized, bounded PCM capture for the three master-bus taps. */

interface ArmMessage {
  type: 'arm';
  startFrame: number;
  frameCount: number;
}

interface StopMessage {
  type: 'stop';
}

declare const currentFrame: number;

class CaptureWorkletProcessor extends AudioWorkletProcessor {
  private startFrame = 0;
  private frameCount = 0;
  private capturedFrames = 0;
  private armed = false;
  private nextFrame: number | null = null;
  private awaitingClock = false;

  constructor(options: AudioWorkletNodeOptions) {
    super(options);
    this.port.onmessage = (event: MessageEvent<ArmMessage | StopMessage>) => {
      if (event.data.type === 'arm') {
        this.startFrame = Math.max(currentFrame, Math.floor(event.data.startFrame));
        this.frameCount = Math.max(0, Math.floor(event.data.frameCount));
        this.capturedFrames = 0;
        this.nextFrame = null;
        this.awaitingClock = false;
        this.armed = this.frameCount > 0;
        this.port.postMessage({
          type: 'armed',
          startFrame: this.startFrame,
          frameCount: this.frameCount,
        });
      } else {
        this.finish('stopped');
      }
    };
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.armed) return true;
    const quantumFrames = inputs.find(input => input[0]?.length)?.[0].length ?? 128;
    // Chromium may publish the previous stamp even though new PCM arrived.
    // Track callbacks *before* the armed start too. Otherwise a stale stamp
    // on the first wanted block discards it and shifts the entire capture.
    const reported = currentFrame;
    // The first callback after attaching a worklet to a running context can
    // report zero. Start tracking one block before the armed interval.
    if (this.nextFrame === null && reported + 2 * quantumFrames <= this.startFrame) return true;
    const quantumStart = this.nextFrame ?? reported;
    const repeated = this.nextFrame !== null && !this.awaitingClock
      && reported === quantumStart - quantumFrames;
    if ((reported !== quantumStart && !repeated)
        || (this.nextFrame === null && reported > this.startFrame)) {
      this.finish('discontinuity');
      return true;
    }
    this.nextFrame = quantumStart + quantumFrames;
    this.awaitingClock = repeated;
    // A repeat on the last block needs one more timestamp to confirm it.
    if (this.capturedFrames === this.frameCount) {
      this.finish('complete');
      return true;
    }
    const quantumEnd = quantumStart + quantumFrames;
    if (quantumEnd <= this.startFrame) return true;

    const sourceOffset = this.capturedFrames === 0
      ? Math.max(0, this.startFrame - quantumStart)
      : 0;
    const length = Math.min(
      quantumFrames - sourceOffset,
      this.frameCount - this.capturedFrames,
    );
    if (length <= 0) return true;
    const captureOffset = this.capturedFrames;
    const captureStart = this.startFrame + captureOffset;
    const taps = inputs.map(input => {
      const inputChannels = input.length > 0 ? input : [new Float32Array(quantumFrames)];
      const channels = inputChannels.map(channel => channel.slice(sourceOffset, sourceOffset + length));
      return channels.map(channel => channel.buffer);
    });
    const transfer = taps.flat();
    this.port.postMessage({
      type: 'chunk',
      absoluteFrame: captureStart,
      renderFrame: reported + sourceOffset,
      captureOffset,
      frameCount: length,
      taps,
    }, transfer);
    this.capturedFrames += length;

    if (this.capturedFrames === this.frameCount && !repeated) this.finish('complete');
    return true;
  }

  private finish(reason: 'complete' | 'stopped' | 'discontinuity'): void {
    if (!this.armed && reason === 'stopped') return;
    this.armed = false;
    this.port.postMessage({
      type: 'done',
      reason,
      startFrame: this.startFrame,
      frameCount: this.frameCount,
      capturedFrames: this.capturedFrames,
    });
  }
}

registerProcessor('capture-worklet', CaptureWorkletProcessor);
