import { isRecord } from './host.ts';

export const dataKnowledgeContract = 'ontology-knowledge-data-v1';
export const programmedKnowledgeContract = dataKnowledgeContract;

export interface ModelKnowledge {
  graph: Record<string, unknown>;
  vocabulary: unknown[];
}

const builtins = new Set([
  'String',
  'Int',
  'Float',
  'Bool',
  'DateTimeUtc',
  'EpochMillis',
  'LocalDate',
  'DateTimeTz',
  'TimeZone',
  'Percent',
  'Ratio',
  'Count',
  'Scalar',
  'Bytes',
  'KB',
  'MB',
  'GB',
  'TB',
  'KiB',
  'MiB',
  'GiB',
  'TiB',
  'BitsPerSecond',
  'KilobitsPerSecond',
  'MegabitsPerSecond',
  'GigabitsPerSecond',
  'BytesPerSecond',
  'PacketsPerSecond',
  'Milliseconds',
  'Seconds',
  'Minutes',
  'Hours',
  'Days',
  'Dbm',
  'DegreesCelsius',
  'Watts',
]);

const encodePart = (v: unknown): string =>
  encodeURIComponent(String(v)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const addr = (root: string, id: string): string => root + '/' + encodePart(id);
const memberAddr = (ds: string, cat: string, id: string): string => addr('datasets', ds) + '#' + cat + '/' + encodePart(id);
const uniq = (xs: unknown[]): string[] => [
  ...new Set(xs.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)),
];

type ReferenceSite = { path: string[]; target: string; target_path?: string[] };
type PendingNode = { key: string; value: Record<string, unknown>; siteMap: Map<string, ReferenceSite> };

function addSite(siteMap: Map<string, ReferenceSite>, path: string[], target: string, targetPath?: string[]) {
  const site: ReferenceSite = { path, target, ...(targetPath ? { target_path: targetPath } : {}) };
  siteMap.set(JSON.stringify(site), site);
}

function collectNotes(spec: Record<string, any> | undefined, fieldSet: Set<string> | null) {
  const byKey = new Map<string, { names: string[]; docs: string[] }>();
  const byField = new Map<string, { names: string[]; docs: string[] }>();
  const ensure = (map: Map<string, { names: string[]; docs: string[] }>, k: string) => {
    let cur = map.get(k);
    if (!cur) {
      cur = { names: [], docs: [] };
      map.set(k, cur);
    }
    return cur;
  };
  if (!spec) return { byKey, byField };
  for (const d of spec.dimensions || []) {
    if (Array.isArray(d.keys) && d.keys.length === 1 && d.description) {
      ensure(byKey, 'dimensions/' + d.keys[0]).docs.push(d.description);
    }
  }
  const addNotes = (notes: Record<string, any>, field?: string) => {
    const fn = field ? ensure(byField, field) : undefined;
    for (const a of notes.aliases || []) {
      if (typeof a.id !== 'string' || a.id.startsWith('_')) continue;
      const cat = a.kind === 'Measure' ? 'measures' : 'dimensions';
      ensure(byKey, cat + '/' + a.id).names.push(a.label);
      if (fn) fn.names.push(a.label);
    }
    for (const lt of notes.localized_texts || []) {
      if (typeof lt.id !== 'string' || lt.id.startsWith('_')) continue;
      const cat = lt.kind === 'Measure' ? 'measures' : 'dimensions';
      const n = ensure(byKey, cat + '/' + lt.id);
      n.names.push(lt.label);
      if (fn) fn.names.push(lt.label);
      if (lt.summary) {
        n.docs.push(lt.summary);
        if (fn) fn.docs.push(lt.summary);
      }
    }
    for (const desc of notes.descriptions || []) {
      if (typeof desc.id !== 'string' || desc.id.startsWith('_')) continue;
      const cat = desc.kind === 'Measure' ? 'measures' : 'dimensions';
      const n = ensure(byKey, cat + '/' + desc.id);
      n.names.push(desc.label);
      if (fn) fn.names.push(desc.label);
      if (desc.summary) {
        n.docs.push(desc.summary);
        if (fn) fn.docs.push(desc.summary);
      }
    }
  };
  for (const f of spec.fields || []) {
    const hasPublicField = typeof f.name === 'string' && f.name.length > 0 &&
      !f.name.startsWith('_') && (!fieldSet || fieldSet.has(f.name));
    addNotes(f, hasPublicField ? f.name : undefined);
  }
  if (spec.member_notes) addNotes(spec.member_notes);
  return { byKey, byField };
}

/** Materialize ontology-knowledge-v5 graph and vocabulary from pure declarative data descriptors. */
export function buildKnowledgeFromData(data: Record<string, any>): ModelKnowledge {
  const entityFacts = new Map<string, PendingNode>();
  const typeFacts = new Map<string, PendingNode>();
  const datasetFacts = new Map<string, PendingNode>();
  const relationFacts = new Map<string, PendingNode>();

  for (const e of data.entities || []) {
    const key = addr('entities', e.entity);
    const cur = entityFacts.get(key) || { key, value: { identities: [] as string[] }, siteMap: new Map() };
    const identities = cur.value.identities as string[];
    if (!identities.includes(e.name)) identities.push(e.name);
    entityFacts.set(key, cur);
  }
  for (const d of data.datasets || []) {
    for (const s of d.subjects || []) {
      const key = addr('entities', s.entity);
      if (!entityFacts.has(key)) entityFacts.set(key, { key, value: { identities: [] }, siteMap: new Map() });
    }
  }
  for (const e of data.enums || []) {
    const key = addr('types', e.name);
    const unitAll = e.members.length > 0 && e.members.every((m: any) => !m.has_payload);
    const values: Record<string, unknown> = Object.create(null);
    for (const m of e.members) {
      if (m.has_payload) continue;
      const names = uniq([m.label, m.doc]);
      values[m.id] = {
        label: m.label || m.id,
        ...(names.length ? { names } : {}),
        ...(m.doc ? { doc: m.doc } : {}),
        wires: [m.itag != null ? { Int: m.itag } : { String: m.wire }],
      };
    }
    typeFacts.set(key, {
      key,
      value: {
        name: e.name,
        kind: 'Enum',
        reverse_references: unitAll,
        ...(e.order_by_itag ? { canonical_order: e.members.map((m: any) => m.id) } : {}),
        variants: e.members.map((m: any) => ({ name: m.id, names: uniq([m.label, m.doc]), payload: m.has_payload ? 'Payload' : null })),
        values,
      },
      siteMap: new Map(),
    });
  }
  for (const q of data.quantities || []) {
    const key = addr('types', q.name);
    if (!typeFacts.has(key)) {
      typeFacts.set(key, {
        key,
        value: {
          name: q.name,
          kind: q.kind || 'Newtype',
          ...(q.unit ? { unit: q.unit } : {}),
          ...(Array.isArray(q.calculations) && q.calculations.length ? { calculations: q.calculations } : {}),
          reverse_references: false,
        },
        siteMap: new Map(),
      });
    }
  }
  for (const e of data.entities || []) {
    const key = addr('types', e.name);
    if (!typeFacts.has(key)) {
      typeFacts.set(key, {
        key,
        value: { name: e.name, kind: 'Newtype', representation: e.representation, reverse_references: false },
        siteMap: new Map(),
      });
    }
  }
  for (const cd of data.catalog || []) {
    for (const m of cd.members || []) {
      const t = m.logical;
      if (
        !t ||
        typeof t !== 'string' ||
        builtins.has(t) ||
        t.startsWith('Reference(') ||
        t.startsWith('Option(') ||
        t.startsWith('Opaque:')
      ) {
        continue;
      }
      const key = addr('types', t);
      if (!typeFacts.has(key)) typeFacts.set(key, { key, value: { name: t, kind: 'Newtype', reverse_references: false }, siteMap: new Map() });
    }
  }

  const dsSpecMap = new Map<string, Record<string, any>>((data.datasets || []).map((d: any) => [d.id, d]));
  const catMap = new Map<string, Record<string, any>>((data.catalog || []).map((c: any) => [c.id, c]));
  const parentMap = new Map<string, string>((data.subsets || []).map((s: any) => [s.dataset, s.parent]));
  const relationSourcesByRel = new Map<string, string[]>();
  for (const d of data.datasets || []) {
    for (const rs of d.relation_sources || []) {
      const prev = relationSourcesByRel.get(rs.relation) || [];
      for (const s of rs.sources || []) if (!prev.includes(s)) prev.push(s);
      relationSourcesByRel.set(rs.relation, prev);
    }
  }

  for (const pe of data.prepared_entities || []) {
    const dsId = pe.id;
    const dsKey = addr('datasets', dsId);
    const spec = dsSpecMap.get(dsId);
    const parentId = parentMap.get(dsId);
    const parentSpec = parentId ? dsSpecMap.get(parentId) : undefined;
    const cat = catMap.get(dsId);
    const catMembers = new Map<string, Record<string, any>>(((cat && cat.members) || []).map((m: any) => [m.id + ':' + m.kind, m]));
    const siteMap = new Map<string, ReferenceSite>();
    const fields: Record<string, unknown> = Object.create(null);
    const timeRoles: Record<string, unknown> = Object.create(null);
    const fieldSet = new Set<string>();

    for (const f of pe.fields || []) {
      if (!f.name || typeof f.name !== 'string' || f.name.startsWith('_')) continue;
      fieldSet.add(f.name);
      const extField = pe.extension && Array.isArray(pe.extension.fields) && pe.extension.fields.includes(f.name);
      const tKey = addr('types', f.declared_type);
      const hasFieldType = typeFacts.has(tKey);
      const fTypeRef = hasFieldType ? tKey : f.declared_type;
      if (hasFieldType) addSite(siteMap, ['fields', f.name], tKey);
      fields[f.name] = {
        column: f.column,
        nullable: f.nullable,
        type: fTypeRef,
        ...(extField ? { source: pe.extension.table } : {}),
      };
      if (f.time) {
        timeRoles[f.name] = {
          field: memberAddr(dsId, 'fields', f.name),
          encoding: f.time.encoding,
          semantics: f.time.semantics,
        };
      }
    }

    const parentNotes = collectNotes(parentSpec, fieldSet);
    const ownNotes = collectNotes(spec, fieldSet);
    const rawSubjects =
      spec && spec.subjects && spec.subjects.length ? spec.subjects : (parentSpec && parentSpec.subjects) || [];
    const subjects: { entity: string; field: string }[] = [];
    for (const s of rawSubjects) {
      if (!fieldSet.has(s.field)) continue;
      const entKey = addr('entities', s.entity);
      if (!entityFacts.has(entKey)) continue;
      subjects.push({ entity: entKey, field: memberAddr(dsId, 'fields', s.field) });
      addSite(siteMap, [], entKey);
    }

    const dimensions: Record<string, Record<string, unknown>> = Object.create(null);
    for (const d of pe.dimensions || []) {
      const cm = catMembers.get(d.id + ':dimension');
      const logical = (cm && cm.logical) || d.ty || 'String';
      const tKey = addr('types', logical);
      const hasTypeNode = typeFacts.has(tKey);
      const typeVal = hasTypeNode ? tKey : logical;
      if (hasTypeNode) addSite(siteMap, ['dimensions', d.id], tKey);
      const note = ownNotes.byKey.get('dimensions/' + d.id) || parentNotes.byKey.get('dimensions/' + d.id);
      const names = note ? uniq(note.names) : [];
      const doc = note ? uniq(note.docs).join('\n') : '';
      dimensions[d.id] = {
        type: typeVal,
        nullable: d.nullable,
        computed: d.computed,
        projectable: d.projectable,
        filterable: d.filterable,
        groupable: d.groupable,
        ...(typeof d.orderable === 'boolean' ? { orderable: d.orderable } : {}),
        ops: d.ops,
        ...(fieldSet.has(d.field_name) ? { field: memberAddr(dsId, 'fields', d.field_name) } : {}),
        ...(Array.isArray(d.canonical_order) && d.canonical_order.length ? { canonical_order: d.canonical_order } : {}),
        ...(names.length ? { names } : {}),
        ...(doc ? { doc } : {}),
      };
    }

    const measures: Record<string, Record<string, unknown>> = Object.create(null);
    for (const m of pe.measures || []) {
      const cm = catMembers.get(m.id + ':measure');
      const logical = (cm && cm.logical) || 'Float';
      const tKey = addr('types', logical);
      const hasTypeNode = typeFacts.has(tKey);
      const typeVal = hasTypeNode ? tKey : logical;
      if (hasTypeNode) addSite(siteMap, ['measures', m.id], tKey);
      const note =
        ownNotes.byKey.get('measures/' + m.id) ||
        parentNotes.byKey.get('measures/' + m.id) ||
        ownNotes.byKey.get('dimensions/' + m.id) ||
        parentNotes.byKey.get('dimensions/' + m.id) ||
        ownNotes.byField.get(m.field_name) ||
        parentNotes.byField.get(m.field_name);
      const names = note ? uniq(note.names) : [];
      const doc = note ? uniq(note.docs).join('\n') : '';
      const metric =
        typeof m.metric === 'string' && m.metric
          ? m.metric
          : cm && cm.measure
            ? cm.measure.metric
            : undefined;
      const quant =
        (cm && cm.measure && cm.measure.quant) ||
        (typeof m.unit === 'string' && m.unit ? m.unit : undefined);
      const allowedReductions = Array.isArray(m.allowed_reductions) ? m.allowed_reductions : undefined;
      const additiveAxes = Array.isArray(m.additive_axes) ? m.additive_axes : undefined;
      measures[m.id] = {
        type: typeVal,
        aggregate: m.aggregate,
        distinct: m.distinct,
        ...(m.aggregate === 'Avg' ? { statistic: 'Mean' } : {}),
        ...(fieldSet.has(m.field_name)
          ? { field: memberAddr(dsId, 'fields', m.field_name), anchor_field: memberAddr(dsId, 'fields', m.field_name) }
          : {}),
        ...(metric ? { metric } : {}),
        ...(quant ? { quant } : {}),
        ...(typeof m.unit === 'string' && m.unit ? { unit: m.unit } : {}),
        ...(allowedReductions ? { allowed_reductions: allowedReductions } : {}),
        ...(typeof m.allow_state === 'string' && m.allow_state ? { allow_state: m.allow_state } : {}),
        ...(typeof m.additive === 'boolean' ? { additive: m.additive } : {}),
        ...(additiveAxes && additiveAxes.length ? { additive_axes: additiveAxes } : {}),
        ...(m.computed_op ? { computed: { op: m.computed_op, left: m.computed_left, right: m.computed_right } } : {}),
        ...(names.length ? { names } : {}),
        ...(doc ? { doc } : {}),
      };
    }

    const members: { name: string; field: string; dimensions: string[]; measures: string[]; counters: string[]; types: string[] }[] = [];
    if (subjects.length) {
      const memberMap = new Map<
        string,
        { name: string; field: string; dimensions: string[]; measures: string[]; counters: string[]; types: string[] }
      >();
      for (const [id, d] of Object.entries(dimensions)) {
        const f = (d.field as string | undefined) || memberAddr(dsId, 'dimensions', id);
        const p = memberMap.get(f) || {
          name: id,
          field: f,
          dimensions: [],
          measures: [],
          counters: [],
          types: [],
        };
        p.dimensions.push(memberAddr(dsId, 'dimensions', id));
        if (typeof d.type === 'string' && !p.types.includes(d.type)) p.types.push(d.type);
        memberMap.set(f, p);
      }
      for (const [id, m] of Object.entries(measures)) {
        const rawField = (m.field || m.anchor_field) as string | undefined;
        const f = rawField || memberAddr(dsId, 'measures', id);
        const isCounter = m.aggregate === 'Count';
        const key = isCounter ? memberAddr(dsId, 'measures', id) : f;
        const existing = memberMap.get(key);
        const rawName = rawField ? decodeURIComponent(rawField.split('/').at(-1)!) : id;
        const name = isCounter ? id : existing ? existing.name : rawName.startsWith('_') ? id : rawName;
        const p = existing || { name, field: f, dimensions: [], measures: [], counters: [], types: [] };
        p[isCounter ? 'counters' : 'measures'].push(memberAddr(dsId, 'measures', id));
        if (typeof m.type === 'string' && !p.types.includes(m.type)) p.types.push(m.type);
        memberMap.set(key, p);
      }
      for (const p of memberMap.values()) members.push(p);
    }

    const desc = (spec && spec.description) || (parentSpec && parentSpec.description);
    datasetFacts.set(dsKey, {
      key: dsKey,
      value: {
        ...(cat && cat.symbol ? { symbol: cat.symbol } : {}),
        source: pe.table,
        grain: pe.grain,
        ...(pe.extension ? { extension: pe.extension } : {}),
        ...(desc && desc.label ? { names: [desc.label] } : {}),
        ...(desc && desc.summary ? { doc: desc.summary } : {}),
        ...(subjects.length ? { subjects } : {}),
        ...(members.length ? { members } : {}),
        fields,
        dimensions,
        measures,
        ...(Object.keys(timeRoles).length ? { time_roles: timeRoles } : {}),
      },
      siteMap,
    });
  }

  for (const r of data.prepared_relations || []) {
    const fromKey = addr('datasets', r.from_dataset);
    const toKey = addr('datasets', r.to_dataset);
    if (!datasetFacts.has(fromKey) || !datasetFacts.has(toKey)) continue;
    const relKey = addr('relations', r.id);
    const siteMap = new Map<string, ReferenceSite>();
    addSite(siteMap, [], fromKey);
    addSite(siteMap, [], toKey);
    const names = uniq([r.label]);
    const srcNames = relationSourcesByRel.get(r.id) || [];
    relationFacts.set(relKey, {
      key: relKey,
      value: {
        relation: r.id,
        ...(r.symbol ? { symbol: r.symbol } : {}),
        from_dataset: fromKey,
        to_dataset: toKey,
        cardinality: { from: r.from_cardinality, to: r.to_cardinality },
        ...(r.nav_from_role ? { nav_from_role: r.nav_from_role } : {}),
        ...(r.nav_to_role ? { nav_to_role: r.nav_to_role } : {}),
        ...(typeof r.kind === 'string' && r.kind ? { relation_kind: r.kind } : {}),
        ...(typeof r.has_guard === 'boolean' ? { has_guard: r.has_guard } : {}),
        ...(names.length ? { names } : {}),
        ...(r.summary ? { doc: r.summary } : {}),
        ...(srcNames.length ? { source_names: srcNames } : {}),
      },
      siteMap,
    });
  }

  const finalizeNode = (n: PendingNode) => {
    const reference_sites = [...n.siteMap.values()];
    const references = [...new Set(reference_sites.map((s) => s.target).filter((t) => t !== n.key))].sort();
    return { key: n.key, value: n.value, references, reference_sites };
  };
  const facts = [...entityFacts.values(), ...typeFacts.values(), ...datasetFacts.values()].map(finalizeNode);
  const relations = [...relationFacts.values()].map(finalizeNode);
  const vocabulary: Record<string, unknown>[] = [];
  const pushVocab = (
    key: string,
    kind: string,
    name: string,
    val: Record<string, unknown>,
    owner: string | null,
    ownerValue: string | null,
  ) => {
    const rawNames = Array.isArray(val.names) ? val.names : [];
    const aliases = uniq([...rawNames, val.label, val.symbol]).filter((a) => a !== name);
    vocabulary.push({ key, kind, name, doc: typeof val.doc === 'string' ? val.doc : '', aliases, owner, ownerValue });
  };

  for (const f of facts) {
    const seg = f.key.split('/');
    const rootKind = seg[0] === 'entities' ? 'Entity' : seg[0] === 'datasets' ? 'Dataset' : 'Ty';
    const rootName = decodeURIComponent(seg[1]);
    pushVocab(f.key, rootKind, rootName, f.value, null, null);
    const owner = seg[0] === 'datasets' ? 'dataset' : 'ty';
    for (const [cat, kind] of [
      ['fields', 'Field'],
      ['dimensions', 'Dimension'],
      ['measures', 'Measure'],
      ['time_roles', 'TimeRole'],
      ['values', 'Value'],
    ] as const) {
      const dir = f.value[cat];
      if (!isRecord(dir)) continue;
      for (const [mName, mVal] of Object.entries(dir)) {
        if (!isRecord(mVal)) continue;
        pushVocab(f.key + '#' + cat + '/' + encodePart(mName), kind, mName, mVal, owner, rootName);
      }
    }
  }
  for (const r of relations) {
    const name = decodeURIComponent(r.key.split('/')[1]);
    pushVocab(r.key, 'Relation', name, r.value, null, null);
  }

  return {
    graph: {
      knowledge_contract: 'ontology-knowledge-v5',
      intent_contract: 'ontology-intent-v1',
      addressing: 'node-member-uri-v1',
      discovery_roots: ['entities', 'datasets', 'relations'],
      revision: typeof data.revision === 'string' && data.revision ? data.revision : 'v1',
      facts,
      relations,
      items: [],
    },
    vocabulary,
  };
}

/** Validate a pure-data knowledge publication and materialize its graph and vocabulary without dynamic JS execution. */
export async function collectProgrammedKnowledge(publication: unknown): Promise<ModelKnowledge> {
  if (
    !isRecord(publication) ||
    publication.knowledge_contract !== dataKnowledgeContract ||
    !isRecord(publication.data)
  ) {
    throw new Error('Invalid data knowledge publication');
  }
  return buildKnowledgeFromData(publication.data);
}
