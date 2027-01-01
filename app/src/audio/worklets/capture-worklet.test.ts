import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

class Harness {
  readonly port = { onmessage: null as ((event: MessageEvent) => void) | null, postMessage: vi.fn() };
}

type Constructor = new () => Harness & { process(inputs: Float32Array[][]): boolean };
let Processor: Constructor;

beforeAll(async () => {
  vi.stubGlobal('AudioWorkletProcessor', Harness);
  vi.stubGlobal('registerProcessor', (name: string, constructor: Constructor) => {
    expect(name).toBe('capture-worklet');
    Processor = constructor;
  });
  await import('./capture.worklet');
});

afterAll(() => { vi.unstubAllGlobals(); });

function capture(frameCount: number, startFrame = 256) {
  vi.stubGlobal('currentFrame', 0);
  const processor = new Processor();
  processor.port.onmessage?.({ data: { type: 'arm', startFrame, frameCount } } as MessageEvent);
  const calls = processor.port.postMessage.mock.calls;
  return {
    block(raw: number, actual = raw) {
      vi.stubGlobal('currentFrame', raw);
      processor.process([[Float32Array.from({ length: 128 }, (_, index) => actual + index)]]);
    },
    chunks: () => calls.map(([message]) => message).filter(message => message.type === 'chunk'),
    done: () => calls.map(([message]) => message).find(message => message.type === 'done'),
  };
}

describe('master capture worklet clock', () => {
  it('ignores the initial zero stamp during worklet setup before the armed interval', () => {
    const session = capture(128, 7680);
    for (const frame of [0, 7424, 7552, 7680]) session.block(frame);
    expect(session.done()).toMatchObject({ reason: 'complete', capturedFrames: 128 });
    expect(session.chunks()[0]).toMatchObject({ absoluteFrame: 7680, renderFrame: 7680 });
  });

  it('keeps the first armed quantum when its worklet stamp repeats, including a partial start', () => {
    const session = capture(259, 259);
    session.block(0);
    session.block(128);
    session.block(128, 256);
    session.block(384);
    session.block(512);
    session.block(640);
    const chunks = session.chunks();
    expect(chunks.map(m => [m.absoluteFrame, m.renderFrame, m.frameCount])).toEqual([
      [259, 131, 125], [384, 384, 128], [512, 512, 6],
    ]);
    const pcm = chunks.flatMap(m => Array.from(new Float32Array(m.taps[0][0])));
    expect(pcm).toEqual(Array.from({ length: 259 }, (_, index) => 259 + index));
    expect(session.done()).toMatchObject({ reason: 'complete', capturedFrames: 259 });
  });

  it('requires clock recovery before reporting a repeat at the end as complete', () => {
    const session = capture(150);
    for (const frame of [0, 128, 256]) session.block(frame);
    session.block(256, 384);
    expect(session.done()).toBeUndefined();
    session.block(512);
    expect(session.done()).toMatchObject({ reason: 'complete', capturedFrames: 150 });
  });

  it.each([
    ['missing callback', [0, 128, 256, 512, 640]],
    ['missing first armed block', [0, 128, 384, 512]],
    ['missing leading block', [384, 512]],
    ['stalled clock', [0, 128, 256, 256, 256]],
    ['unverified last repeat', [0, 128, 256, 256, 640]],
    ['clock moves backwards', [0, 128, 256, 128, 512]],
  ] as const)('rejects %s', (_, stamps) => {
    const session = capture(150);
    for (const frame of stamps) session.block(frame);
    expect(session.done()).toMatchObject({ reason: 'discontinuity' });
  });
});
