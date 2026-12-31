/** Only record order is insignificant. Array indexes are authored positions. */
function order(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(order);
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const result: Record<string, unknown> = keys.includes('__proto__') ? Object.create(null) : {};
  for (const key of keys) result[key] = order(record[key]);
  return result;
}

export function stableJson(value: unknown): string {
  return JSON.stringify(order(value));
}
