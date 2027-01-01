// Four peak taps and one sample counter. The output stays silent.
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
    for (let i = 0; i < 4; i++) {
      let peak = 0;
      for (const channel of inputs[i]) {
        for (const sample of channel) peak = Math.max(peak, Math.abs(sample));
      }
      row.push(peak);
    }
    const counter = inputs[4][0];
    const first = counter?.[0] * 4194304 || 0;
    let invalid = 0;
    if (first) {
      for (let i = 0; i < counter.length; i++) {
        if (counter[i] * 4194304 !== first + i) invalid++;
      }
    }
    row.push(first, invalid);
    this.blocks.push(row);
    return true;
  }
}
registerProcessor('playback-meter', Probe);
