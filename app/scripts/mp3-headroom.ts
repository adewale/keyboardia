/**
 * Shift MPEG-1 Layer III global_gain by one quantum (1.50515 dB). Restricted
 * to the 128 kbps, unprotected 44.1/48 kHz frames used by this remediation.
 * No PCM or spectral data is re-encoded. Applying the inverse restores the
 * source exactly, including ID3 metadata, bit reservoir and encoder padding.
 */
export function shiftMp3Headroom(input: Buffer, step: -1 | 1): Buffer {
  const bytes = Buffer.from(input);
  let position = 0;
  if (bytes.toString('ascii', 0, 3) === 'ID3') {
    position = 10 + (bytes[6] << 21) + (bytes[7] << 14) + (bytes[8] << 7) + bytes[9];
  }
  let count = 0;
  while (position < bytes.length) {
    const rate = [44100, 48000][(bytes[position + 2] >> 2) & 3];
    if (bytes.readUInt16BE(position) !== 0xfffb || (bytes[position + 2] >> 4) !== 9 || !rate) {
      throw new Error(`Unsupported MPEG frame at ${position}`);
    }
    const length = Math.floor(144 * 128000 / rate) + ((bytes[position + 2] >> 1) & 1);
    if (position + length > bytes.length) throw new Error('Truncated MPEG frame');
    const mono = (bytes[position + 3] >> 6) === 3;
    // Side information begins after the header, with 9 main data bits,
    // 5/3 private bits and 4 scfsi bits per channel. Each granule is 59 bits.
    const start = (position + 4) * 8 + (mono ? 18 : 20);
    for (let index = 0; index < (mono ? 2 : 4); index++) {
      const granule = start + index * 59;
      const dataBits = bytes.readUIntBE(granule >> 3, 3) >>> (12 - (granule & 7)) & 4095;
      if (dataBits === 0) continue; // Empty granule, including Info/Xing headers.
      const gainBit = granule + 12 + 9; // part2_3_length and big_values
      const offset = gainBit >> 3;
      const shift = 8 - (gainBit & 7);
      const word = bytes.readUInt16BE(offset);
      const initial = (word >> shift) & 255;
      // Some encoders emit empty granules with non-zero part2 (scale factors).
      if (initial === 0) continue;
      const gain = initial + step;
      if (gain <= 0 || gain > 255) throw new Error('MPEG gain out of range');
      bytes.writeUInt16BE(word + (step << shift), offset);
      count++;
    }
    position += length;
  }
  if (count === 0) throw new Error('No coded MPEG granules');
  return bytes;
}
