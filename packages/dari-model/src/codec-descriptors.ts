import type { Type, ValueCodec } from '@local/dari-core';

type NumberRange = { min: number; max: number };
type EnumCase = { name: string; wire: unknown };
type CodecDescriptor =
  | { kind: 'optional'; inner: CodecDescriptor }
  | { kind: 'scalar'; primary: string; ranges: NumberRange[]; operations: readonly string[] | null }
  | {
      kind: 'enum';
      storage: 'String' | 'Int';
      cases: EnumCase[];
      variant_labels: [string, string[]][];
      tags: [string, number][];
      order: string[];
    };

type MappingCase = { name: string; wires: unknown[] };
type MappingDescriptor = { cases: MappingCase[]; fallback: string | null };
type TypeEntry = { key: string; codec: number; presentation: number; semantic: number };

export interface CodecDescriptors {
  meanResults: [string, { logical: string; storage: string }][];
  codecs: CodecDescriptor[];
  presentations: (Type['presentation'] | null)[];
  semantics: { identity?: string | null; semantic?: string | null; conversion_unit?: Type['conversionUnit'] | null }[];
  types: TypeEntry[];
  mappingDefinitions: MappingDescriptor[];
  mappings: [string, number][];
}

export interface CodecArtifacts {
  codecs: Record<string, ValueCodec>;
  presentations: Record<string, Type['presentation']>;
  meanResults: Record<string, { logical: string; storage: string }>;
  semantics: Record<string, { identity?: string; semantic?: string; conversion_unit?: Type['conversionUnit'] }>;
  mappings: Record<string, { cases: readonly { name: string; wires: readonly unknown[] }[]; fallback: string | null; map(value: unknown): unknown }>;
}

export type WireDecode = {
  wire_kind: 'String' | 'Int';
  entries: [string, string][];
  fallback: string | null;
};

type WireDecodeMeta = {
  base: ValueCodec;
  wireDecode: WireDecode;
  nullable: boolean;
};

const wireDecodeMeta = new WeakMap<ValueCodec, WireDecodeMeta>();

export function wrapCodecWithWireDecode(
  base: ValueCodec,
  wireDecode: WireDecode,
  nullable: boolean,
): ValueCodec {
  const isInt = wireDecode.wire_kind === 'Int';
  const parseWire = (raw: string): string | number => {
    if (!isInt) return raw;
    const n = Number(raw);
    if (!Number.isSafeInteger(n)) throw new TypeError('invalid Int wire_decode entry');
    return n;
  };
  const byWire = new Map<string | number, string | number>(
    wireDecode.entries.map(([w, t]) => [parseWire(w), parseWire(t)]),
  );
  const fallbackVal = wireDecode.fallback === null ? null : parseWire(wireDecode.fallback);
  const wrapped: ValueCodec = freeze({
    ...base,
    decode: (value: unknown) => {
      if (value === null && nullable) return null;
      const validType = isInt ? Number.isSafeInteger(value) : typeof value === 'string';
      if (validType && byWire.has(value as string | number)) {
        return base.decode(byWire.get(value as string | number)!);
      }
      if (fallbackVal !== null) return base.decode(fallbackVal);
      if (nullable) return null;
      throw new TypeError('unmapped wire value');
    },
  });
  wireDecodeMeta.set(wrapped, { base, wireDecode, nullable });
  return wrapped;
}

export function unwrapWireDecode(codec: ValueCodec): WireDecodeMeta | undefined {
  return wireDecodeMeta.get(codec);
}

const freeze = Object.freeze;

export function makeCodec(d: CodecDescriptor, primary: Record<string, ValueCodec>): ValueCodec {
  if (d.kind === 'optional') {
    const inner = makeCodec(d.inner, primary);
    return freeze({
      ...inner,
      parse: (v: unknown) => (v === null ? null : inner.parse(v)),
      encode: (v: unknown) => (v === null ? null : inner.encode(v)),
      decode: (v: unknown) => (v === null ? null : inner.decode(v)),
    });
  }
  if (d.kind === 'scalar') {
    const base = primary[d.primary];
    if (!base) throw new TypeError('missing primary codec ' + d.primary);
    if (!d.ranges.length && d.operations === null) return base;
    const parse = (value: unknown) => {
      const parsed = base.parse(value);
      for (const r of d.ranges) {
        if ((parsed as number) < r.min || (parsed as number) > r.max) {
          throw new TypeError('value outside model range');
        }
      }
      return parsed;
    };
    return freeze({
      ...(d.operations === null ? {} : { operations: freeze([...d.operations]) }),
      parse,
      encode: (v: unknown) => base.encode(parse(v)),
      decode: (v: unknown) => parse(base.decode(v)),
    });
  }
  if (d.kind !== 'enum') throw new TypeError('unknown model codec kind');
  const byName = new Map(d.cases.map((c) => [c.name, c.wire]));
  const byWire = new Map(d.cases.map((c) => [c.wire, c.name]));
  const byTag = new Map(d.tags.map(([name, tag]) => [tag, name]));
  const parse = (value: unknown) => {
    if (typeof value === 'string' && byName.has(value)) return freeze({ tag: value });
    if (Number.isSafeInteger(value) && byTag.has(value as number)) return freeze({ tag: byTag.get(value as number)! });
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === 1 &&
      byName.has((value as { tag: string }).tag)
    ) {
      return freeze({ tag: (value as { tag: string }).tag });
    }
    throw new TypeError('expected closed enum variant');
  };
  return freeze({
    variants: freeze(d.cases.map((c) => c.name)),
    order: freeze([...d.order]),
    parse,
    variantLabels: freeze(
      Object.fromEntries(d.variant_labels.flatMap(([name, names]) => (names.length ? [[name, names[names.length - 1]]] : []))),
    ),
    encode: (value: unknown) => byName.get((parse(value) as { tag: string }).tag),
    decode: (value: unknown) => {
      if (!(d.storage === 'Int' ? Number.isSafeInteger(value) : typeof value === 'string') || !byWire.has(value)) {
        throw new TypeError('unknown closed enum value');
      }
      return freeze({ tag: byWire.get(value)! });
    },
  });
}

function makeMapping(d: MappingDescriptor) {
  const byWire = new Map(d.cases.flatMap((c) => c.wires.map((w) => [w, c.name] as const)));
  const sample = d.cases[0].wires[0];
  return freeze({
    cases: freeze(d.cases.map((c) => freeze({ name: c.name, wires: freeze([...c.wires]) }))),
    fallback: d.fallback,
    map: (value: unknown) => {
      if (value === null) return null;
      if (typeof value !== typeof sample || (typeof sample === 'number' && !Number.isSafeInteger(value))) {
        throw new TypeError('invalid field mapping source');
      }
      if (byWire.has(value)) return freeze({ tag: byWire.get(value)! });
      if (d.fallback !== null) return freeze({ tag: d.fallback });
      throw new TypeError('unmapped strict field value');
    },
  });
}

export function buildCodecArtifacts(descriptors: CodecDescriptors, primary: Record<string, ValueCodec>): CodecArtifacts {
  if (!descriptors || typeof descriptors !== 'object' || !Array.isArray(descriptors.codecs) || !Array.isArray(descriptors.types)) {
    throw new Error('Model must publish valid pure-data codec_descriptors');
  }
  const implementations = descriptors.codecs.map((d) => makeCodec(d, primary));
  const mappingImplementations = (descriptors.mappingDefinitions ?? []).map(makeMapping);
  const codecs = freeze(Object.fromEntries(descriptors.types.map((t) => [t.key, implementations[t.codec]])));
  const presentations = freeze(
    Object.fromEntries(
      descriptors.types.map((t) => {
        const value = descriptors.presentations[t.presentation];
        return [t.key, value === null || value === undefined ? undefined : { ...value }];
      }),
    ),
  );
  const meanResults = freeze(Object.fromEntries(descriptors.meanResults ?? []));
  const semantics = freeze(
    Object.fromEntries(
      descriptors.types.map((t) => {
        const raw = descriptors.semantics[t.semantic] ?? {};
        const entry: { identity?: string; semantic?: string; conversion_unit?: Type['conversionUnit'] } = {};
        if (raw.identity != null) entry.identity = raw.identity;
        if (raw.semantic != null) entry.semantic = raw.semantic;
        if (raw.conversion_unit != null) entry.conversion_unit = raw.conversion_unit;
        return [t.key, entry];
      }),
    ),
  );
  const mappings = freeze(Object.fromEntries((descriptors.mappings ?? []).map(([key, index]) => [key, mappingImplementations[index]])));
  return { codecs, presentations, meanResults, semantics, mappings };
}
