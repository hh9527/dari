import type {InfoPoint} from './dari-info-contract.ts';
import type {SemanticGraph} from './knowledge-graph.ts';
import {routePoints,isPathNavigable,pathFanoutScore,type RouteIntent} from './point-navigation.ts';
import {isRecord} from './util.ts';
import {resolveIdentityTargetDatasets,type ModelCheckPort} from '@local/dari-core';

export type UnionEdgeCoverage = {mapped: string[]; absent: string[]; unmodeled: string[]};
export type PathRiskSummary = {
  navigable: boolean;
  canExpand: boolean;
  canDropSource: boolean;
  hasGuard: boolean;
  hasDisj: boolean;
  hasPriority: boolean;
  hasSubsetFilter: boolean;
  mappedMembers: string[];
  absentMembers: string[];
  unmodeledMembers: string[];
};
export type ReferenceBridgeHint = {member: string; role: 'subject' | 'reference'; nullable: boolean; targetSymbol: string; nextRole?: string};
const VALID_INTENTS: readonly RouteIntent[] = ['filter_source', 'read_target', 'count_target'];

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
    throw new RouteInputError('route-invalid-arguments', 'arguments', 'requires an object with from, to, optional via, intent, and preserve_source.');
  }
  const extra = Object.keys(args).find(key => !['from', 'to', 'via', 'intent', 'preserve_source'].includes(key));
  if (extra !== undefined) {
    throw new RouteInputError('route-invalid-arguments', JSON.stringify(extra), 'is unexpected. Use only from, to, optional via, intent, and preserve_source.');
  }
  const {from, to, via = [], intent, preserve_source} = args;
  if (!Array.isArray(via)) {
    throw new RouteInputError('route-invalid-arguments', 'via', 'must be an ordered array of public Dataset symbols.');
  }
  if (intent !== undefined && (typeof intent !== 'string' || !(VALID_INTENTS as readonly string[]).includes(intent))) {
    throw new RouteInputError('route-invalid-arguments', 'intent', 'must be one of "filter_source", "read_target", or "count_target".');
  }
  if (preserve_source !== undefined && typeof preserve_source !== 'boolean') {
    throw new RouteInputError('route-invalid-arguments', 'preserve_source', 'must be a boolean.');
  }
  const routeIntent = intent as RouteIntent | undefined;
  if (routeIntent === 'filter_source' && preserve_source === true) {
    throw new RouteInputError('route-invalid-arguments', 'preserve_source', 'conflicts with intent "filter_source": filtering source rows by target existence cannot preserve unmatched sources. Omit preserve_source or use "read_target" / "count_target".');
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
  const data = routePoints(graph, {
    from: path(source),
    to: path(target),
    via: waypoints.map(path),
    ...(routeIntent ? {extraDepthForNavigable: true} : {}),
  });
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
  const dsLabel = (id: string) => datasetSymbolById.get(id) ?? labels['datasets/' + encodeURIComponent(id)] ?? (typeof graph.datasets?.[id]?.symbol === 'string' ? graph.datasets[id].symbol as string : undefined) ?? id;
  const unionsById = new Map((graph.abstractDatasetUnions ? [...graph.abstractDatasetUnions.values()] : []).map(u => [u.id, u]));
  for (const path of data.paths) {
    for (const edge of path.edges) {
      for (const endpointId of [edge.from, edge.to]) {
        const union = unionsById.get(endpointId);
        if (!union) continue;
        const covKey = `${union.id}\0${edge.relation}`;
        if (unionCoverage[covKey]) continue;
        const rel = union.relations?.find(r => r.symbol === edge.relation);
        if (!rel) continue;
        const byMember = new Map(rel.members.map(m => [m.dataset, m]));
        const mapped: string[] = [];
        const absent: string[] = [];
        const unmodeled: string[] = [];
        for (const id of union.datasets) {
          const m = byMember.get(id);
          if (!m) unmodeled.push(dsLabel(id));
          else if (m.absent) absent.push(dsLabel(id));
          else mapped.push(dsLabel(id));
        }
        if (absent.length || unmodeled.length || (mapped.length && mapped.length < union.datasets.length)) {
          unionCoverage[covKey] = {mapped, absent, unmodeled};
        }
      }
    }
  }
  const referenceBridges: ReferenceBridgeHint[] = [];
  if (contractModel && data.from.startsWith('datasets/')) {
    const fromId = decodeURIComponent(data.from.slice('datasets/'.length));
    const fromDs = Object.values(contractModel.datasets).find(d => d.id === fromId);
    if (fromDs?.identityTargets?.length) {
      const seen = new Set<string>();
      for (const {target, targets: matchedTargets} of resolveIdentityTargetDatasets(fromDs, contractModel)) {
        for (const targetDs of matchedTargets) {
          const targetNode = 'datasets/' + encodeURIComponent(targetDs.id);
          for (const path of data.paths) {
            if (path.edges.length >= 2 && path.nodes[1] === targetNode) {
              const e1 = path.edges[1];
              const fwd = path.directions ? path.directions[1] === 'to' : e1.from === targetNode;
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
  const summarizePathRisk = (p: (typeof data.paths)[number]): PathRiskSummary => {
    let canExpand = false, canDropSource = false, hasGuard = false, hasDisj = false, hasPriority = false;
    const mapped = new Set<string>(), absent = new Set<string>(), unmodeled = new Set<string>();
    p.edges.forEach((edge, j) => {
      const fwd = p.directions ? p.directions[j] === 'to' : edge.from === p.nodes[j];
      const reachedCard = edge.cardinality?.[fwd ? 'to' : 'from'];
      if (reachedCard === 'Many0' || reachedCard === 'Many1' || reachedCard === 'Many') canExpand = true;
      if (reachedCard === 'Optional' || reachedCard === 'Many0') canDropSource = true;
      if (edge.hasGuard || edge.guard !== null) hasGuard = true;
      if (edge.relationKind === 'disj') hasDisj = true;
      if (edge.relationKind === 'priority') hasPriority = true;
      const cov = unionCoverage[`${edge.from}\0${edge.relation}`] ?? unionCoverage[`${edge.to}\0${edge.relation}`];
      if (cov) {
        for (const m of cov.mapped) mapped.add(m);
        for (const m of cov.absent) absent.add(m);
        for (const m of cov.unmodeled) unmodeled.add(m);
      }
    });
    return {
      navigable: isPathNavigable(p),
      canExpand,
      canDropSource,
      hasGuard,
      hasDisj,
      hasPriority,
      hasSubsetFilter: Boolean(p.filters?.length),
      mappedMembers: [...mapped],
      absentMembers: [...absent],
      unmodeledMembers: [...unmodeled],
    };
  };
  let pathSummaries = data.paths.map(summarizePathRisk);
  if (routeIntent && data.paths.length > 1) {
    const intentPenalty = (s: PathRiskSummary) => {
      if (routeIntent === 'filter_source') return (s.hasSubsetFilter ? 2 : 0) + (s.hasDisj ? 1 : 0);
      if (routeIntent === 'read_target') return (preserve_source ? 0 : (s.canDropSource ? 1 : 0)) + (s.canExpand ? 1 : 0);
      return (s.canExpand ? 1 : 0) + (preserve_source ? 0 : (s.canDropSource ? 1 : 0));
    };
    const paired = data.paths.map((p, idx) => ({path: p, summary: pathSummaries[idx], idx}));
    paired.sort((a, b) =>
      (a.summary.navigable ? 0 : 1) - (b.summary.navigable ? 0 : 1) ||
      (a.summary.unmodeledMembers.length > 0 ? 1 : 0) - (b.summary.unmodeledMembers.length > 0 ? 1 : 0) ||
      (a.summary.absentMembers.length > 0 ? 1 : 0) - (b.summary.absentMembers.length > 0 ? 1 : 0) ||
      intentPenalty(a.summary) - intentPenalty(b.summary) ||
      a.path.edges.length - b.path.edges.length ||
      pathFanoutScore(a.path) - pathFanoutScore(b.path) ||
      a.idx - b.idx,
    );
    data.paths = paired.map(x => x.path);
    pathSummaries = paired.map(x => x.summary);
  }
  return {
    data,
    labels,
    ...(routeIntent ? {intent: routeIntent} : {}),
    ...(preserve_source !== undefined ? {preserveSource: preserve_source} : {}),
    pathSummaries,
    ...(Object.keys(unionCoverage).length ? {unionCoverage} : {}),
    ...(referenceBridges.length ? {referenceBridges} : {}),
  };
}
