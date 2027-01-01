import { expect, it } from 'vitest';
import { beforeExpression, verifyExpressionCalibration } from '../scripts/expression-calibration';
import receipt from '../sample-pipeline/remediation-receipts/expression.json';

it('reconstructs all original manifests from only the recorded expression edits', () => {
  verifyExpressionCalibration();
  expect(receipt.instruments.filter(item => item.width !== null)).toHaveLength(18);
  expect(receipt.tuning).toHaveLength(12);
  const guitar = receipt.instruments.find(item => item.id === 'acoustic-guitar')!;
  expect(beforeExpression(guitar.id, guitar.manifestSha256)).toBe(guitar.baseManifestSha256);
  expect(() => beforeExpression(guitar.id, guitar.baseManifestSha256)).toThrow(/unrecorded expression/);
});

it('detects lost tuning entries and altered gain or velocity history even when the shipped bytes match', () => {
  const changes = structuredClone(receipt);
  changes.tuning.pop();
  expect(() => verifyExpressionCalibration(undefined, changes)).toThrow(/original manifest/);
  const gain = structuredClone(receipt);
  gain.instruments.find(item => item.id === 'clarinet')!.gains[0].previousGainDb = 0;
  expect(() => verifyExpressionCalibration(undefined, gain)).toThrow(/original manifest/);
  const width = structuredClone(receipt);
  width.instruments.find(item => item.id === 'piano')!.previousWidth = 2;
  expect(() => verifyExpressionCalibration(undefined, width)).toThrow(/original manifest/);
});

it('reverses a common root trim across every velocity layer and take before checking earlier edits', () => {
  const changes = structuredClone(receipt);
  const bass = changes.instruments.find(item => item.id === 'finger-bass')!;
  const trims = bass.rootTrims!.byNoteDb;
  expect(Object.keys(trims)).toContain('36');
  Object.assign(trims, { 36: -.5 });
  expect(() => verifyExpressionCalibration(undefined, changes)).toThrow(/manifest before root trims/);
  Object.assign(trims, { 36: -3 });
  expect(() => verifyExpressionCalibration(undefined, changes)).toThrow(/invalid root trim/);
});

it('reverses the same correction on all takes of a velocity layer without touching neighboring layers', () => {
  const changes = structuredClone(receipt);
  const bass = changes.instruments.find(item => item.id === 'finger-bass')!;
  const corrections = bass.layerTrims!.byNoteAndVelocityDb;
  expect(corrections['21:0']).not.toBe(corrections['21:33']);
  Object.assign(corrections, { '21:0': -.5 });
  expect(() => verifyExpressionCalibration(undefined, changes)).toThrow(/manifest before layer trims/);
  Object.assign(corrections, { '21:0': -3 });
  expect(() => verifyExpressionCalibration(undefined, changes)).toThrow(/invalid layer trim/);
});

it('keeps key balance independent of the original recording and layer gains', () => {
  const changes = structuredClone(receipt);
  const edited = changes.instruments.find(item => item.id === 'flute')!;
  expect(edited.beforeKeyBalanceSha256).not.toBe(edited.manifestSha256);
  edited.beforeKeyBalanceSha256 = edited.manifestSha256;
  expect(() => verifyExpressionCalibration(undefined, changes)).toThrow(/manifest before key balance/);
});
