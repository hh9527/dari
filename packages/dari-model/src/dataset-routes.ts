import type {InfoPoint} from './dari-info-contract.ts';
import type {SemanticGraph} from './knowledge-graph.ts';
import {routePoints} from './point-navigation.ts';
import {isRecord} from './util.ts';
import type {ModelCheckPort} from '@local/dari-core';

export type UnionEdgeCoverage = {absent: string[]; unmodeled: string[]};
export type ReferenceBridgeHint = {member: string; role: 'subject' | 'reference'; nullable: boolean; targetSymbol: string; nextRole?: string};

export class RouteInputError extends Error {
  readonly code: 'route-invalid-symbol' | 'route-unknown-dataset' | 'route-invalid-arguments';
  readonly parameter: string;

  constructor(code: RouteInputError['code'], parameter: string, message: string) {
    super(`${parameter} ${message}`);
    this.name = 'RouteInputError';
    this.code = code;
    this.parameter = parameter;
  }
}

export function isRouteInputError(error: unknown): error is RouteInputError {
  return error instanceof RouteInputError;
}

export async function routesByDatasetSymbol(
  graph: SemanticGraph,
  args: unknown,
  inspect?: (points: InfoPoint[]) => Promise<Record<string, unknown>>,
  contractModel?: ModelCheckPort,
) {
  if (!isRecord(args)) {
    throw new RouteInputError('route-invalid-arguments', 'arguments', 'requires an object with from, to and optional via.');
  }
  const extra = Object.keys(args).find(key => !['from', 'to', 'via'].includes(key));
  if (extra !== undefined) {
    throw new RouteInputError('route-invalid-arguments', JSON.stringify(extra), 'is unexpected. Use only from, to and optional via.');
  }
  const {from, to, via = []} = args;
  if (!Array.isArray(via)) {
    throw new RouteInputError('route-invalid-arguments', 'via', 'must be an ordered array of public Dataset symbols.');
  }
  const unions = new Map<string, string>();
  for (const union of graph.abstractDatasetUnions?.values() ?? []) {
    for (const alias of [union.id, union.all, union.all ? union.rowType : undefined]) {
      if (alias) unions.set(alias, union.id);
    }
  }
  const hint = 'Copy a public Dataset or union symbol from dari_kg_discover or dari_kg_info.';
  function endpoint(parameter: string, value: unknown) {
    if (typeof value !== 'string') {
      throw new RouteInputError('route-invalid-symbol', parameter, `requires a public Dataset or union symbol. ${hint}`);
    }
    const label = JSON.stringify(value.slice(0, 200));
    if (!/^[A-Za-z_][A-Za-z_0-9]*(?:::[A-Za-z_][A-Za-z_0-9]*)+$/.test(value)) {
      throw new RouteInputError('route-invalid-symbol', parameter, `${label} is not a public Dataset or union symbol. ${hint}`);
    }
    return {parameter, symbol: value, label};
  }
  const source = endpoint('from', from);
  const target = endpoint('to', to);
  const waypoints = Array.from(via, (value, index) => endpoint(`via[${index}]`, value));
  if (!inspect) throw new Error('Published Dataset resolution is unavailable');
  const symbols = new Set([source, target, ...waypoints].map(point => point.symbol));
  const concrete = [...symbols].filter(symbol => !unions.has(symbol));
  const resolved = concrete.length
    ? await inspect(concrete.map(symbol => ({id: symbol, kind: 'DatasetSymbol', symbol})))
    : {};
  function path(point: typeof source) {
    const union = unions.get(point.symbol);
    if (union) return union;
    const contract = resolved[point.symbol];
    const id = isRecord(contract) ? contract.knowledgeId : undefined;
    if (typeof id !== 'string' || !/^datasets\/[^/]+$/.test(id)) {
      throw new RouteInputError('route-unknown-dataset', point.parameter, `${point.label} is an unknown public Dataset or union. ${hint}`);
    }
    return id;
  }
  const data = routePoints(graph, {from: path(source), to: path(target), via: waypoints.map(path)});
  const points = new Map<string, InfoPoint>();
  for (const id of [data.from, data.to, ...data.via, ...data.paths.flatMap(path => path.nodes)]) {
    if (id.startsWith('datasets/')) {
      points.set(id, {id, kind: 'Dataset', dataset: decodeURIComponent(id.slice('datasets/'.length))});
    }
  }
  for (const path of data.paths) {
    for (const edge of path.edges) {
      const id = edge.relation;
      if (!id.startsWith('relations/')) continue;
      points.set(id, {id, kind: 'Relation', relation: decodeURIComponent(id.slice('relations/'.length))});
    }
  }
  const contracts = points.size ? await inspect([...points.values()]) : {};
  const labels = Object.fromEntries(Object.entries(contracts).flatMap(([id, contract]) => {
    const label = isRecord(contract) ? contract.dataset ?? contract.symbol : undefined;
    return typeof label === 'string' && label ? [[id, label]] : [];
  }));
  for (const union of graph.abstractDatasetUnions?.values() ?? []) {
    if (union.all) labels[union.id] = union.all;
  }
  const unionCoverage: Record<string, UnionEdgeCoverage> = {};
  const datasetSymbolById = new Map<string, string>();
  if (contractModel) {
    for (const ds of Object.values(contractModel.datasets)) datasetSymbolById.set(ds.id, ds.symbol);
  }
  const dsLabel = (id: string) => datasetSymbolById.get(id) ?? labels['datasets/' + encodeURIComponent(id)] ?? id;
  for (const path of data.paths) {
    for (const edge of path.edges) {
      if (unionCoverage[edge.relation]) continue;
      for (const union of graph.abstractDatasetUnions?.values() ?? []) {
        const rel = union.relations?.find(r => r.symbol === edge.relation);
        if (!rel) continue;
        const byMember = new Map(rel.members.map(m => [m.dataset, m]));
        const absent: string[] = [];
        const unmodeled: string[] = [];
        for (const id of union.datasets) {
          const m = byMember.get(id);
          if (!m) unmodeled.push(dsLabel(id));
          else if (m.absent) absent.push(dsLabel(id));
        }
        if (absent.length || unmodeled.length) unionCoverage[edge.relation] = {absent, unmodeled};
      }
    }
  }
  const referenceBridges: ReferenceBridgeHint[] = [];
  if (contractModel && data.from.startsWith('datasets/')) {
    const fromId = decodeURIComponent(data.from.slice('datasets/'.length));
    const fromDs = Object.values(contractModel.datasets).find(d => d.id === fromId);
    if (fromDs?.identityTargets?.length) {
      const concrete = Object.values(contractModel.datasets).filter(d => !contractModel.virtualSubDatasets?.has(d.id));
      const seen = new Set<string>();
      for (const target of fromDs.identityTargets) {
        if (target.role !== 'subject' && target.role !== 'reference') continue;
        const matchedTargets = concrete.filter(d =>
          d.identityKeys?.length === 1 &&
          d.identityTargets?.some(t => t.member === d.identityKeys![0] && t.role === 'record' && t.logical === target.logical));
        for (const targetDs of matchedTargets) {
          const targetNode = 'datasets/' + encodeURIComponent(targetDs.id);
          for (const path of data.paths) {
            if (path.edges.length >= 2 && path.nodes[1] === targetNode) {
              const e1 = path.edges[1];
              const fwd = e1.from === targetNode;
              const nextRole = fwd ? e1.fromNavRole : e1.toNavRole;
              const key = `${target.member}\0${targetDs.symbol}\0${nextRole ?? ''}`;
              if (seen.has(key)) continue;
              seen.add(key);
              referenceBridges.push({
                member: target.member,
                role: target.role,
                nullable: fromDs.members[target.member]?.type?.kind === 'option',
                targetSymbol: targetDs.symbol,
                ...(nextRole ? {nextRole} : {}),
              });
            }
          }
          if (targetNode === data.to) {
            const key = `${target.member}\0${targetDs.symbol}\0`;
            if (!seen.has(key)) {
              seen.add(key);
              referenceBridges.push({
                member: target.member,
                role: target.role,
                nullable: fromDs.members[target.member]?.type?.kind === 'option',
                targetSymbol: targetDs.symbol,
              });
            }
          }
        }
      }
      referenceBridges.sort((a, b) => (a.role === b.role ? 0 : a.role === 'subject' ? -1 : 1) || a.member.localeCompare(b.member));
    }
  }
  return {
    data,
    labels,
    ...(Object.keys(unionCoverage).length ? {unionCoverage} : {}),
    ...(referenceBridges.length ? {referenceBridges} : {}),
  };
}
