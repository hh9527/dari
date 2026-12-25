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

/** 只展示模型明确发布的能力与关系，避免从命名猜测关联。 */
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
  return hints.size ? ['### 主体集合 → 关联集合及能力名', ...hints].join('\n') : '';
}

/** VA 词表保留集合的全大写公开名和 Trait 的原始短名，其余名称和别名拆词去重。 */
export function renderWholeVocabulary(index: RetrievalIndex): string {
  const kinds = new Set(['Dimension','Measure','Dataset','Entity','Ty','Type','Value','Relation']);
  const words = new Set<string>();
  const shortStopWords = new Set(['an','as','at','be','by','do','if','in','is','it','of','on','or','so','to','up','we']);
  const add = (value: string) => {
    const parts = value.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').match(/[A-Za-z][A-Za-z0-9]*/g) ?? [];
    for (const part of parts) {
      const word = part.toLowerCase();
      if (word.length >= 2 && !shortStopWords.has(word)) words.add(word);
    }
  };
  const isCollectionName = (name: string) => /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(name);
  for (const union of index.knowledge.abstractDatasetUnions?.values() ?? []) {
    for (const symbol of [union.id, union.all]) {
      const name = symbol?.split('::').at(-1);
      if (name && isCollectionName(name)) words.add(name);
    }
    for (const {symbol} of unionTraits(union)) {
      const name = symbol.split('::').at(-1);
      if (name && !symbol.includes('@') && !name.startsWith('source_')) words.add(name);
    }
    union.names.forEach(add);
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
        if (term.kind === 'Dataset' && isCollectionName(pubShort)) words.add(pubShort);
        else add(pubShort);
      }
      if (term.kind === 'Relation' && rootFact) {
        if (typeof rootFact.nav_from_role === 'string') add(rootFact.nav_from_role);
        if (typeof rootFact.nav_to_role === 'string') add(rootFact.nav_to_role);
      }
      const humanAliases = term.aliases.filter(alias => alias !== pubSymbol && alias !== pubShort && !alias.includes('::') && !alias.includes('@') && !alias.startsWith('source_'));
      humanAliases.forEach(add);
      continue;
    }
    add(id);add(term.name);term.aliases.forEach(add);
  }
  const sorted = [...words].sort((a, b) => a.localeCompare(b, 'en'));
  return '### 词表\n' + sorted.map(word => '- ' + word).join('\n');
}
