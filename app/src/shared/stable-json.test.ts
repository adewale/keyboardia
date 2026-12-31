import { expect, it } from 'vitest';
import { stableJson } from './stable-json';

it('preserves arrays, unknown key names and nested authored values independently of key order', () => {
  const a = JSON.parse('{"__proto__":7,"steps":[1,0],"lock":{"pitch":2,"volume":0}}');
  const b = JSON.parse('{"lock":{"volume":0,"pitch":2},"steps":[1,0],"__proto__":7}');
  expect(JSON.parse(stableJson(a))).toEqual(a);
  expect(stableJson(a)).toBe(stableJson(b));
  expect(stableJson(a)).not.toBe(stableJson({ ...b, steps: [0, 1] }));
});
