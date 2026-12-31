import {readReferences} from './reference-contracts.ts';
import {readUnionSets, unionTraits} from './abstract-dataset-unions.ts';
import {readRelationPaths} from './relation-paths.ts';
import { readSubsets } from './virtual-subdatasets.ts';
import { collectProgrammedKnowledge, programmedKnowledgeContract } from './programmed-knowledge.ts';
import { derivePublishedKnowledge } from './published-knowledge.ts';
import { refPath, type SemanticGraph } from './knowledge-graph.ts';
import { isRecord } from './host.ts';
import type { LogFn } from './host.ts';
import type { ModelCheckPort } from '@local/dari-core';
import type { Settings } from './config.ts';
import type { Runner } from './runners.ts';

/** 一条词条：检索与词汇表出口共用的最小面。 */
export interface Term {
  key: string;
  kind: string;
  name: string;
  doc: string;
  aliases: string[];
  owner: string | null;
  ownerValue: unknown;
}

/** 反向引用索引里的一条引用边。 */
export interface ReferenceEdge {
  source: string;
  target: string;
  link: string;
}

/** 内存里的检索层：词汇表 + 反向引用索引 + 已知 key 集合。 */
export interface RetrievalIndex {
  revision: string;
  knowledge: SemanticGraph;
  canonicalTypeIds?: ReadonlyMap<string, string>;
  contractModel?: ModelCheckPort;
  contract: unknown;
  meta: Record<string, unknown>;
  terms: Term[];
  keys: Set<string>;
  links: ReferenceEdge[];
}

/** 派生检索层需要的两处：设置（domain）与 wasm 宿主。 */
export interface IndexWorkspace {
  publishedKnowledge?: unknown;
  polymorphicReferences?: unknown;
  abstractDatasetUnions?: unknown;
  virtualSubDatasets?: unknown;
  relationPaths?: unknown;
  contractModel?: ModelCheckPort;
  presentationItems?: unknown;
  settings: Settings;
  runner: Runner | null;
}

/** Execute the trusted build-time knowledge program and validate its result. */
export async function buildRetrievalIndex(entry: IndexWorkspace, sha: string, log: LogFn): Promise<RetrievalIndex> {
  if (!isRecord(entry.publishedKnowledge) || entry.publishedKnowledge.knowledge_contract !== programmedKnowledgeContract) {
    throw new Error(` knowledge publication requires ${programmedKnowledgeContract}; rebuild the model`);
  }
  const result = await collectProgrammedKnowledge(entry.publishedKnowledge);
  const index = derivePublishedKnowledge(result.graph, entry.presentationItems, result.vocabulary);
  if (entry.polymorphicReferences !== undefined) {
    index.knowledge.polymorphicReferences=readReferences(entry.polymorphicReferences,
      dataset=>Object.hasOwn(index.knowledge.datasets,dataset));
  }
  if (entry.abstractDatasetUnions !== undefined) {
    index.knowledge.abstractDatasetUnions = readUnionSets(entry.abstractDatasetUnions,
      dataset=>Object.hasOwn(index.knowledge.datasets,dataset));
  }
  if (entry.virtualSubDatasets !== undefined) {
    index.knowledge.virtualSubDatasets = readSubsets(entry.virtualSubDatasets,
      dataset=>Object.hasOwn(index.knowledge.datasets,dataset));
  }
  if (entry.relationPaths !== undefined) {
    index.knowledge.relationPaths=readRelationPaths(entry.relationPaths);
  }
  if (entry.contractModel !== undefined) {
    index.contractModel = entry.contractModel;
  }
  log(`[dari] build-time knowledge ${sha} · ${index.keys.size} facts`);
  return index;
}

export interface VocabularyEntry {
  kind: 'collection' | 'trait' | 'metric' | 'role' | 'value' | 'unit' | 'time_role';
  token: string;
  owner?: string;
  target?: string;
  label?: string;
  providers?: { datasetSymbol: string; measureId: string }[];
}

export interface VocabularyIndex {
  collections: string[];
  traits: string[];
  metrics: { metric: string; providers: { datasetSymbol: string; measureId: string }[] }[];
  roles: { owner: string; target: string; role: string }[];
  domains: { domain: string; values: { variant: string; label?: string }[] }[];
  units: string[];
  timeRoles: { datasetSymbol: string; field: string }[];
  entries: VocabularyEntry[];
}

const isUpperCollectionName = (name: string) => /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(name);
const shortSym = (sym: string) => sym.split('::').at(-1)!;
const isPublicSymbol = (sym?: unknown): sym is string =>
  typeof sym === 'string' && !!sym && sym !== 'none' && !sym.includes('@') && !shortSym(sym).startsWith('source_') && !shortSym(sym).startsWith('_');

/** Build a structured semantic vocabulary index preserving full symbols, metrics, roles, and domain-scoped terms. */
export function buildVocabularyIndex(index: RetrievalIndex): VocabularyIndex {
  const graph = index.knowledge;
  const collections = new Set<string>();
  const traits = new Set<string>();
  const metricMap = new Map<string, Map<string, { datasetSymbol: string; measureId: string }>>();
  const roleMap = new Map<string, { owner: string; target: string; role: string }>();
  const units = new Set<string>();
  const timeRoles: { datasetSymbol: string; field: string }[] = [];
  const timeRoleKeys = new Set<string>();

  const dsSymbolById = new Map<string, string>();
  for (const [dsId, ds] of Object.entries(graph.datasets ?? {})) {
    const sym = typeof ds?.symbol === 'string' && ds.symbol ? ds.symbol : undefined;
    if (sym) dsSymbolById.set(dsId, sym);
    if (sym && isPublicSymbol(sym)) {
      const short = shortSym(sym);
      if (isUpperCollectionName(short)) collections.add(short);
    }
    if (Array.isArray(ds?.implements)) {
      for (const traitSym of ds.implements) {
        if (isPublicSymbol(traitSym)) traits.add(shortSym(traitSym));
      }
    }
    const ownerLabel = sym && isPublicSymbol(sym) ? shortSym(sym) : dsId;
    if (ds?.measures && typeof ds.measures === 'object') {
      for (const [mId, m] of Object.entries(ds.measures as Record<string, any>)) {
        if (!m || typeof m !== 'object' || mId.startsWith('_')) continue;
        if (typeof m.metric === 'string' && m.metric && !m.metric.startsWith('_') && !m.metric.startsWith('source_')) {
          let provs = metricMap.get(m.metric);
          if (!provs) metricMap.set(m.metric, provs = new Map());
          const key = `${ownerLabel}.${mId}`;
          if (!provs.has(key)) provs.set(key, { datasetSymbol: ownerLabel, measureId: mId });
        }
        for (const u of [m.unit, m.quant]) {
          if (typeof u === 'string' && u && !u.startsWith('_')) units.add(u);
        }
      }
    }
    if (ds?.time_roles && typeof ds.time_roles === 'object') {
      for (const field of Object.keys(ds.time_roles)) {
        if (field.startsWith('_')) continue;
        const key = `${ownerLabel}.${field}`;
        if (!timeRoleKeys.has(key)) {
          timeRoleKeys.add(key);
          timeRoles.push({ datasetSymbol: ownerLabel, field });
        }
      }
    }
  }

  const unions = graph.abstractDatasetUnions;
  const resolveEndpointShort = (ref: string): string => {
    const clean = ref.startsWith('datasets/') ? decodeURIComponent(ref.slice('datasets/'.length)) : ref;
    const unionSym = unions?.get(clean)?.all ?? unions?.get(clean)?.id;
    const sym = unionSym ?? dsSymbolById.get(clean) ?? (graph.datasets?.[clean]?.symbol as string | undefined) ?? clean;
    return isPublicSymbol(sym) ? shortSym(sym) : '';
  };

  for (const union of unions?.values() ?? []) {
    for (const sym of [union.id, union.all]) {
      if (isPublicSymbol(sym)) {
        const name = shortSym(sym);
        if (isUpperCollectionName(name)) collections.add(name);
      }
    }
    for (const { symbol } of unionTraits(union)) {
      if (isPublicSymbol(symbol)) traits.add(shortSym(symbol));
    }
    const ownerShort = resolveEndpointShort(union.all ?? union.id);
    for (const rel of union.relations ?? []) {
      const peerShort = resolveEndpointShort(rel.peer);
      if (ownerShort && peerShort && typeof rel.fromRole === 'string' && isPublicSymbol(rel.fromRole)) {
        const key = `${ownerShort}\0${peerShort}\0${rel.fromRole}`;
        roleMap.set(key, { owner: ownerShort, target: peerShort, role: rel.fromRole });
      }
      if (ownerShort && peerShort && typeof rel.toRole === 'string' && isPublicSymbol(rel.toRole)) {
        const key = `${peerShort}\0${ownerShort}\0${rel.toRole}`;
        roleMap.set(key, { owner: peerShort, target: ownerShort, role: rel.toRole });
      }
    }
  }

  for (const rel of Object.values(graph.relations ?? {})) {
    if (!rel || typeof rel !== 'object') continue;
    const fromRef = typeof rel.from_dataset === 'string' ? rel.from_dataset : '';
    const toRef = typeof rel.to_dataset === 'string' ? rel.to_dataset : '';
    const fromShort = fromRef ? resolveEndpointShort(fromRef) : '';
    const toShort = toRef ? resolveEndpointShort(toRef) : '';
    if (fromShort && toShort && typeof rel.nav_from_role === 'string' && isPublicSymbol(rel.nav_from_role)) {
      const key = `${fromShort}\0${toShort}\0${rel.nav_from_role}`;
      roleMap.set(key, { owner: fromShort, target: toShort, role: rel.nav_from_role });
    }
    if (fromShort && toShort && typeof rel.nav_to_role === 'string' && isPublicSymbol(rel.nav_to_role)) {
      const key = `${toShort}\0${fromShort}\0${rel.nav_to_role}`;
      roleMap.set(key, { owner: toShort, target: fromShort, role: rel.nav_to_role });
    }
  }

  const domains: { domain: string; values: { variant: string; label?: string }[] }[] = [];
  for (const [typeId, ty] of Object.entries(graph.types ?? {})) {
    if (!ty || typeof ty !== 'object' || !ty.values || typeof ty.values !== 'object') continue;
    const vals: { variant: string; label?: string }[] = [];
    for (const [variant, vObj] of Object.entries(ty.values as Record<string, any>)) {
      if (/^\d+$/.test(variant)) continue;
      const names: string[] = Array.isArray(vObj?.names) ? vObj.names.filter((s: unknown): s is string => typeof s === 'string') : [];
      const doc = typeof vObj?.doc === 'string' ? vObj.doc : '';
      const label = names.find(n => /\p{Script=Han}/u.test(n)) ?? (doc && doc !== variant ? doc : undefined) ?? names.find(n => n !== variant);
      vals.push({ variant, ...(label ? { label } : {}) });
    }
    if (vals.length) {
      const domainName = typeof ty.name === 'string' && ty.name ? ty.name : typeId;
      domains.push({ domain: domainName, values: vals.sort((a, b) => a.variant.localeCompare(b.variant, 'en')) });
    }
  }
  domains.sort((a, b) => a.domain.localeCompare(b.domain, 'en'));

  const metrics = [...metricMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([metric, provs]) => ({
      metric,
      providers: [...provs.values()].sort((a, b) => `${a.datasetSymbol}.${a.measureId}`.localeCompare(`${b.datasetSymbol}.${b.measureId}`, 'en')),
    }));
  const roles = [...roleMap.values()].sort((a, b) =>
    `${a.owner}\0${a.target}\0${a.role}`.localeCompare(`${b.owner}\0${b.target}\0${b.role}`, 'en'));
  const sortedCollections = [...collections].sort((a, b) => a.localeCompare(b, 'en'));
  const sortedTraits = [...traits].sort((a, b) => a.localeCompare(b, 'en'));
  const sortedUnits = [...units].sort((a, b) => a.localeCompare(b, 'en'));
  timeRoles.sort((a, b) => `${a.datasetSymbol}.${a.field}`.localeCompare(`${b.datasetSymbol}.${b.field}`, 'en'));

  const entries: VocabularyEntry[] = [
    ...sortedCollections.map(token => ({ kind: 'collection' as const, token })),
    ...sortedTraits.map(token => ({ kind: 'trait' as const, token })),
    ...metrics.map(m => ({ kind: 'metric' as const, token: m.metric, providers: m.providers })),
    ...roles.map(r => ({ kind: 'role' as const, token: r.role, owner: r.owner, target: r.target })),
    ...domains.flatMap(d => d.values.map(v => ({ kind: 'value' as const, token: v.variant, owner: d.domain, ...(v.label ? { label: v.label } : {}) }))),
    ...sortedUnits.map(token => ({ kind: 'unit' as const, token })),
    ...timeRoles.map(t => ({ kind: 'time_role' as const, token: t.field, owner: t.datasetSymbol })),
  ];

  return { collections: sortedCollections, traits: sortedTraits, metrics, roles, domains, units: sortedUnits, timeRoles, entries };
}

/** 只展示模型明确发布的能力、角色范围、指标提供方与域限定术语，避免从命名猜测关联。 */
export function renderVocabularyHints(index: RetrievalIndex): string {
  const unions = index.knowledge.abstractDatasetUnions;
  const hints = new Set<string>();
  for (const union of unions?.values() ?? []) {
    const owner = union.all?.split('::').at(-1);
    if (!owner) continue;
    for (const {symbol, member} of unionTraits(union)) {
      const trait = symbol.split('::').at(-1);
      if (!trait || symbol.includes('@') || trait.startsWith('source_')) continue;
      for (const relation of union.relations ?? []) {
        if (relation.fromRole !== member) continue;
        const target = unions?.get(relation.peer)?.id ?? index.knowledge.datasets[relation.peer]?.symbol;
        if (typeof target !== 'string' || target.includes('@')) continue;
        const peer = target.split('::').at(-1);
        if (peer && !peer.startsWith('source_')) hints.add(`- ${owner} → ${peer}：${trait}`);
      }
    }
  }
  const sections: string[] = [];
  if (hints.size) sections.push(['### 主体集合 → 关联集合及能力名', ...hints].join('\n'));
  const vocab = buildVocabularyIndex(index);
  if (vocab.roles.length) {
    sections.push(['### 角色与接收者范围', ...vocab.roles.map(r => `- ${r.owner} → ${r.target}：${r.role}`)].join('\n'));
  }
  if (vocab.metrics.length) {
    sections.push(['### 指标与提供方', ...vocab.metrics.map(m => `- ${m.metric}：${m.providers.map(p => `${p.datasetSymbol}.${p.measureId}`).join('、')}`)].join('\n'));
  }
  if (vocab.domains.length) {
    const domainLines = vocab.domains.map(d => {
      const preview = d.values.slice(0, 12).map(v => v.label ? `${v.variant}(${v.label})` : v.variant).join('、');
      const suffix = d.values.length > 12 ? `、…（共 ${d.values.length} 项）` : '';
      return `- ${d.domain}：${preview}${suffix}`;
    });
    sections.push(['### 枚举域与术语', ...domainLines].join('\n'));
  }
  if (vocab.units.length || vocab.timeRoles.length) {
    const lines: string[] = [];
    if (vocab.units.length) lines.push(`- 量纲单位：${vocab.units.join('、')}`);
    if (vocab.timeRoles.length) lines.push(`- 时间字段：${vocab.timeRoles.map(t => `${t.datasetSymbol}.${t.field}`).join('、')}`);
    sections.push(['### 量纲与时间角色', ...lines].join('\n'));
  }
  return sections.join('\n\n');
}

/** VA 词表保留集合的全大写公开名、Trait 原始短名、指标与角色原名以及短枚举业务词，其余名称和别名拆词去重。 */
export function renderWholeVocabulary(index: RetrievalIndex): string {
  const kinds = new Set(['Dimension','Measure','Dataset','Entity','Ty','Type','Value','Relation']);
  const words = new Set<string>();
  const shortStopWords = new Set(['an','as','at','be','by','do','if','in','is','it','of','on','or','so','to','up','we']);
  const add = (value: string, allowShort = false) => {
    const trimmed = value.trim();
    const singleShortValue = allowShort && /^[A-Za-z]{2,4}$/.test(trimmed);
    const parts = value.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').match(/[A-Za-z][A-Za-z0-9]*/g) ?? [];
    for (const part of parts) {
      const word = part.toLowerCase();
      if (word.length >= 2 && (singleShortValue || !shortStopWords.has(word))) words.add(word);
    }
  };
  const vocab = buildVocabularyIndex(index);
  for (const col of vocab.collections) words.add(col);
  for (const trait of vocab.traits) words.add(trait);
  for (const m of vocab.metrics) {
    words.add(m.metric);
    add(m.metric);
  }
  for (const r of vocab.roles) {
    words.add(r.role);
    add(r.role);
  }
  for (const union of index.knowledge.abstractDatasetUnions?.values() ?? []) {
    union.names.forEach(n => add(n));
  }
  for (const term of index.terms) {
    if (!kinds.has(term.kind)) continue;
    const id = refPath(term.key).at(-1)!;
    const isSymbolRoot = term.kind === 'Dataset' || term.kind === 'Relation';
    const rootFact = term.kind === 'Dataset'
      ? index.knowledge.datasets?.[id]
      : term.kind === 'Relation'
        ? index.knowledge.relations?.[id]
        : undefined;
    const pubSymbol = isSymbolRoot
      ? (typeof rootFact?.symbol === 'string' && rootFact.symbol
        ? rootFact.symbol
        : term.aliases.find(alias => alias.includes('::')))
      : undefined;
    if (isSymbolRoot && pubSymbol) {
      const pubShort = pubSymbol.split('::').at(-1)!;
      if (!pubSymbol.includes('@') && !pubShort.startsWith('source_')) {
        if (term.kind === 'Dataset' && isUpperCollectionName(pubShort)) words.add(pubShort);
        else add(pubShort);
      }
      if (term.kind === 'Relation' && rootFact) {
        if (isPublicSymbol(rootFact.nav_from_role)) {
          words.add(rootFact.nav_from_role);
          add(rootFact.nav_from_role);
        }
        if (isPublicSymbol(rootFact.nav_to_role)) {
          words.add(rootFact.nav_to_role);
          add(rootFact.nav_to_role);
        }
      }
      const humanAliases = term.aliases.filter(alias => alias !== pubSymbol && alias !== pubShort && !alias.includes('::') && !alias.includes('@') && !alias.startsWith('source_'));
      humanAliases.forEach(a => add(a));
      continue;
    }
    const isValue = term.kind === 'Value';
    add(id, isValue);add(term.name, isValue);term.aliases.forEach(a => add(a, isValue));
  }
  const sorted = [...words].sort((a, b) => a.localeCompare(b, 'en'));
  return '### 词表\n' + sorted.map(word => '- ' + word).join('\n');
}
