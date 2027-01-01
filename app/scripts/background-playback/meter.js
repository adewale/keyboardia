// Four independent taps. The output stays silent, including the clock marker.
class Probe extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blocks = [];
    this.port.onmessage = () => this.port.postMessage(this.blocks);
  }

  process(inputs, outputs) {
    // Bound the trace if the page freezes while its audio thread continues.
    if (this.blocks.length >= 32768) return true;
    const row = [currentFrame, outputs[0][0].length];
    for (const input of inputs) {
      let peak = 0;
      for (const channel of input) {
        for (const sample of channel) peak = Math.max(peak, Math.abs(sample));
      }
      row.push(peak);
    }
    this.blocks.push(row);
    return true;
  }
}
registerProcessor('playback-meter', Probe);
