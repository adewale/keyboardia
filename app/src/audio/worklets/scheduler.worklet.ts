import type { WorkletCheckpoint, WorkletSchedulerState as SchedulerState } from '../scheduler-types';
import { SchedulerWindow } from '../scheduler-window';

class SchedulerWorkletProcessor extends AudioWorkletProcessor {
  private disposed = false;
  private readonly timeline = new SchedulerWindow(event => this.port.postMessage(event));

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent) => this.handleMessage(e.data);
  }

  private handleMessage(msg: { type: string; [key: string]: unknown }): void {
    if (this.disposed) return;
    switch (msg.type) {
      case 'start':
        if (!msg.state || typeof msg.state !== 'object') return;
        if (typeof msg.startTime !== 'number') return;
        this.timeline.start(
          msg.state as SchedulerState,
          msg.startTime,
          typeof msg.initialStep === 'number' ? msg.initialStep : undefined,
          typeof msg.initialNextStepTime === 'number' ? msg.initialNextStepTime : undefined,
          typeof msg.playbackEpoch === 'number' ? msg.playbackEpoch : undefined,
          typeof msg.loopIteration === 'number' ? msg.loopIteration : 0,
          msg.primed as WorkletCheckpoint | undefined,
        );
        break;
      case 'dispose':
        this.disposed = true;
        this.timeline.stop();
        break;
      case 'stop':
        this.timeline.stop();
        break;
      case 'updateState':
        if (!msg.state || typeof msg.state !== 'object') return;
        this.timeline.updateState(msg.state as SchedulerState);
        break;
    }
  }

  process(): boolean {
    if (this.disposed) return false;
    this.timeline.schedule(currentTime);
    return true;
  }
}

registerProcessor('scheduler-worklet', SchedulerWorkletProcessor);
