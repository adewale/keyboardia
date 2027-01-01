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
