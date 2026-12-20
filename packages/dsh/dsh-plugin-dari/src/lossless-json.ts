/**
 * Recursively detects values that cannot survive lossless JSON serialization
 * (such as object properties with `undefined`, array `undefined` slots,
 * non-finite numbers, `bigint`/`function`/`symbol`, non-plain objects, or cycles).
 */
export function findNonLosslessJson(value: unknown, path = '$', seen = new Set<object>()): string[] {
  const issues: string[] = [];
  if (value === undefined) {
    issues.push(`${path}: undefined`);
    return issues;
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return issues;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) issues.push(`${path}: non-finite number (${value})`);
    return issues;
  }
  if (typeof value !== 'object') {
    issues.push(`${path}: unsupported ${typeof value}`);
    return issues;
  }
  if (seen.has(value)) {
    issues.push(`${path}: circular reference`);
    return issues;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      issues.push(...findNonLosslessJson(value[i], `${path}[${i}]`, seen));
    }
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      issues.push(`${path}: non-plain object (${proto?.constructor?.name ?? 'unknown'})`);
    } else {
      for (const [k, v] of Object.entries(value)) {
        issues.push(...findNonLosslessJson(v, `${path}.${k}`, seen));
      }
    }
  }
  seen.delete(value);
  return issues;
}

/** Asserts that `value` is strictly lossless JSON, throwing with exact failing paths. */
export function assertLosslessJson(value: unknown, label = 'tool output'): void {
  const issues = findNonLosslessJson(value);
  if (issues.length > 0) {
    throw new Error(`${label} is not lossless JSON:\n- ${issues.slice(0, 20).join('\n- ')}`);
  }
}

/**
 * Normalizes a tool return payload into lossless JSON by omitting object properties
 * whose values are `undefined`, while still failing closed on invalid array elements,
 * non-finite numbers, non-plain objects, bigints, functions, symbols, or cycles.
 */
export function sanitizeLosslessJson<T>(value: T, path = '$', seen = new Set<object>()): T {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Cannot sanitize non-finite number at ${path}`);
    return value;
  }
  if (value === undefined || typeof value !== 'object') {
    throw new Error(`Cannot sanitize ${typeof value} at ${path}`);
  }
  if (seen.has(value)) throw new Error(`Circular reference at ${path}`);
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item, i) => sanitizeLosslessJson(item, `${path}[${i}]`, seen)) as unknown as T;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new Error(`Non-plain object (${proto?.constructor?.name ?? 'unknown'}) at ${path}`);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = sanitizeLosslessJson(v, `${path}.${k}`, seen);
    }
    return out as T;
  } finally {
    seen.delete(value);
  }
}
