import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchWasmGcKnowledge } from '../packages/dari-model/src/telora-model.ts';
import { buildRetrievalIndex } from '../packages/dari-model/src/retrieval.ts';
import { infoContracts } from '../packages/dari-model/src/dari-info-contract.ts';
import { routesByDatasetSymbol, isRouteInputError } from '../packages/dari-model/src/dataset-routes.ts';
import { renderRoutes } from '../packages/dari-model/src/navigation-receipt.ts';
import type { InfoPoint } from '../packages/dari-model/src/dari-info-contract.ts';
import type { SemanticGraph } from '../packages/dari-model/src/knowledge-graph.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.resolve(here, '../../../dist/dari_ic.wasm');

const markdown = registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.md')) return nextLoad(url, context);
    const text = readFileSync(new URL(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(text)}` };
  },
});
const { guidedTools } = await import('../packages/dsh/dsh-plugin-dari/src/guided-tools.ts');
markdown.deregister();

const textOf = (blocks: { text: string }[]) => blocks.map((b) => b.text).join('\n\n');

// --- 1. Synthetic unit invariants ---
function makeGraph(): SemanticGraph {
  return {
    datasets: {
      a: { symbol: 'demo::A' },
      b: { symbol: 'demo::B' },
      c: { symbol: 'demo::C' },
      mid: { symbol: 'demo::MID' },
      site: { symbol: 'demo::SITE' },
    },
    relations: {
      direct_unnav: {
        from_dataset: 'datasets/a',
        to_dataset: 'datasets/b',
        cardinality: { from: 'Many0', to: 'Optional' },
        relation_kind: 'disj',
        has_guard: true,
      },
      via_mid_1: {
        from_dataset: 'datasets/a',
        to_dataset: 'datasets/mid',
        cardinality: { from: 'One', to: 'Many0' },
        nav_from_role: 'mids',
        nav_to_role: 'owner',
        relation_kind: 'priority',
        has_guard: false,
      },
      via_mid_2: {
        from_dataset: 'datasets/mid',
        to_dataset: 'datasets/b',
        cardinality: { from: 'Many0', to: 'Optional' },
        nav_from_role: 'target',
        nav_to_role: 'mids',
      },
    },
    types: {},
    tools: {},
    items: [],
  };
}

const synthGraph = makeGraph();
const synthInspect = async (points: InfoPoint[]) =>
  Object.fromEntries(
    points.map((p) => {
      if (p.kind === 'DatasetSymbol') {
        const short = p.symbol?.split('::').at(-1)?.toLowerCase();
        return [p.id, short && Object.hasOwn(synthGraph.datasets, short) ? { knowledgeId: 'datasets/' + short } : { available: false }];
      }
      if (p.kind === 'Relation' && p.relation) {
        return [p.id, { symbol: 'demo::relations::' + p.relation }];
      }
      if (p.dataset) {
        return [p.id, { dataset: 'demo::' + p.dataset.toUpperCase() }];
      }
      return [p.id, { available: false }];
    }),
  );

// 1a. Argument validation & conflict diagnostics
for (const [args, param, code] of [
  [{ from: 'demo::A', to: 'demo::B', intent: 'filter_source', preserve_source: true }, 'preserve_source', 'route-invalid-arguments'],
  [{ from: 'demo::A', to: 'demo::B', intent: 'bad_intent' }, 'intent', 'route-invalid-arguments'],
  [{ from: 'demo::A', to: 'demo::B', preserve_source: 'yes' }, 'preserve_source', 'route-invalid-arguments'],
] as const) {
  await assert.rejects(
    routesByDatasetSymbol(synthGraph, args, synthInspect),
    (err) => isRouteInputError(err) && err.parameter === param && err.code === code,
  );
}

// Same validation through dari_kg_routes tool
const knowledgeStub = {
  ensureWorkspace: () => ({ modelHash: 'synth' }),
  ensureIndex: async () => ({ knowledge: synthGraph }),
} as unknown as Parameters<typeof guidedTools>[1];
const routesTool = guidedTools([], knowledgeStub, new Map(), synthInspect).find((t) => t.name === 'dari_kg_routes')!;
const conflictRes = await routesTool.execute(
  { from: 'demo::A', to: 'demo::B', intent: 'filter_source', preserve_source: true } as never,
  {} as Parameters<typeof routesTool.execute>[1],
);
assert.equal((conflictRes as { ok: boolean }).ok, false);
const conflictText = textOf(routesTool.output.render({} as never, conflictRes as never));
assert.match(conflictText, /route-invalid-arguments/);
assert.match(conflictText, /preserve_source/);
assert.match(conflictText, /filter_source/);

// 1b. Extra-hop navigable search & ranking under intent + disj vs priority rendering
const noIntent = await routesByDatasetSymbol(synthGraph, { from: 'demo::A', to: 'demo::B' }, synthInspect);
assert.equal(noIntent.data.paths.length, 1, 'without intent, keep shortest-path only');
assert.equal(noIntent.pathSummaries[0].navigable, false);
const noIntentText = textOf(renderRoutes({}, noIntent));
assert.match(noIntentText, /未发布公开导航角色/);
assert.match(noIntentText, /析取多条件（disj）/);
assert.match(noIntentText, /模型限定条件（guard）/);
assert.equal(noIntentText.includes('优先'), false, `disj route receipt must never say 优先:\n${noIntentText}`);

const withIntent = await routesByDatasetSymbol(synthGraph, { from: 'demo::A', to: 'demo::B', intent: 'read_target', preserve_source: true }, synthInspect);
assert.equal(withIntent.data.paths.length, 2, 'with intent, extra hop discovers navigable route');
assert.equal(withIntent.pathSummaries[0].navigable, true, 'navigable path ranked first');
assert.equal(withIntent.pathSummaries[1].navigable, false);
const withIntentText = textOf(renderRoutes({}, withIntent));
assert.match(withIntentText, /优先级链（priority）/);
assert.match(withIntentText, /扩行提示/);
assert.match(withIntentText, /总体风险/);
assert.match(withIntentText, /connect\(allow_none\(\.\.\.\)\)/);

// 1c. Union coverage separation: mapped / absent / unmodeled + unmodeled blocks !exists
const unionGraph = makeGraph();
unionGraph.abstractDatasetUnions = new Map([
  [
    'demo::ALL',
    {
      id: 'demo::ALL',
      all: 'demo::ALL',
      names: ['all'],
      datasets: ['a', 'b', 'c'],
      relations: [
        {
          symbol: 'demo::ALL_SITE',
          fromRole: 'site',
          toRole: 'items',
          peer: 'site',
          cardinality: { from: 'Many0', to: 'Optional' },
          members: [
            { dataset: 'a', relation: 'r_a' },
            { dataset: 'b', absent: true },
            // 'c' omitted -> unmodeled!
          ],
        },
      ],
    },
  ],
]);
const unionFilter = await routesByDatasetSymbol(unionGraph, { from: 'demo::ALL', to: 'demo::SITE', intent: 'filter_source' }, synthInspect);
assert.deepEqual(unionFilter.unionCoverage?.['demo::ALL_SITE'], {
  mapped: ['demo::A'],
  absent: ['demo::B'],
  unmodeled: ['demo::C'],
});
const unionFilterText = textOf(renderRoutes({}, unionFilter));
assert.match(unionFilterText, /已建模：`demo::A`/);
assert.match(unionFilterText, /明确无此关系：`demo::B`/);
assert.match(unionFilterText, /尚未建模：`demo::C`/);
assert.match(unionFilterText, /filter\(exists\(d->site\)\)/);
assert.doesNotMatch(unionFilterText, /filter\(!exists\(d->site\)\)/);
assert.match(unionFilterText, /禁止直接用 `!exists`/);

// 1d. Truncated route list explicitly warns without claiming global optimality
const manyNodes = Array.from({ length: 24 }, (_, i) => `m${i}`);
const truncGraph: SemanticGraph = {
  datasets: Object.fromEntries(['s', 't', ...manyNodes].map((n) => [n, { symbol: 'demo::' + n.toUpperCase() }])),
  relations: Object.fromEntries(
    manyNodes.flatMap((m, i) => [
      [`e1_${i}`, { from_dataset: 'datasets/s', to_dataset: `datasets/${m}`, nav_from_role: `to_${m}`, nav_to_role: 'src' }],
      [`e2_${i}`, { from_dataset: `datasets/${m}`, to_dataset: 'datasets/t', nav_from_role: 'dst', nav_to_role: `from_${m}` }],
    ]),
  ),
  types: {},
  tools: {},
  items: [],
};
const truncInspect = async (points: InfoPoint[]) =>
  Object.fromEntries(
    points.map((p) => {
      if (p.kind === 'DatasetSymbol') {
        const short = p.symbol?.split('::').at(-1)?.toLowerCase();
        return [p.id, short && Object.hasOwn(truncGraph.datasets, short) ? { knowledgeId: 'datasets/' + short } : { available: false }];
      }
      return [p.id, { symbol: p.relation ? 'demo::' + p.relation : 'demo::' + p.dataset?.toUpperCase() }];
    }),
  );
const truncRes = await routesByDatasetSymbol(truncGraph, { from: 'demo::S', to: 'demo::T' }, truncInspect);
assert.equal(truncRes.data.truncated, true);
assert.match(textOf(renderRoutes({}, truncRes)), /不保证包含全局最优路径/);

console.log('[phase4] synthetic invariants PASSED');

// --- 2. Real dist/dari_ic.wasm invariants ---
const payload = await fetchWasmGcKnowledge(wasmPath);
const { contractModel } = payload;
const icIndex = await buildRetrievalIndex(
  {
    publishedKnowledge: payload.knowledge,
    contractModel,
    abstractDatasetUnions: payload.abstract_dataset_unions,
    polymorphicReferences: payload.polymorphic_references,
    virtualSubDatasets: payload.virtual_subdatasets,
    relationPaths: payload.relation_paths,
  },
  wasmPath,
  () => {},
);
const icGraph = icIndex.knowledge;
const icInspect = async (points: InfoPoint[]) => infoContracts(contractModel, points);

// 2a. Same endpoint pair (NETWORK_DEVICE -> NETWORK_PORT) with 3 intents
const fRes = await routesByDatasetSymbol(icGraph, { from: 'ic::NETWORK_DEVICE', to: 'ic::NETWORK_PORT', intent: 'filter_source' }, icInspect, contractModel);
const fText = textOf(renderRoutes({}, fRes));
assert.match(fText, /filter\(exists\(d->ports\)\)/);
assert.match(fText, /filter\(!exists\(d->ports\)\)/);
assert.match(fText, /保留来源行重数/);
assert.doesNotMatch(fText, /->none\b/);

const rRes = await routesByDatasetSymbol(icGraph, { from: 'ic::NETWORK_DEVICE', to: 'ic::NETWORK_PORT', intent: 'read_target', preserve_source: true }, icInspect, contractModel);
const rText = textOf(renderRoutes({}, rRes));
assert.match(rText, /connect\(allow_none\(\.\.\.\)\)/);
assert.match(rText, /可空 Option/);
assert.match(rText, /扩行提示|多对端/);
assert.doesNotMatch(rText, /->none\b/);

const cRes = await routesByDatasetSymbol(icGraph, { from: 'ic::NETWORK_DEVICE', to: 'ic::NETWORK_PORT', intent: 'count_target', preserve_source: true }, icInspect, contractModel);
const cText = textOf(renderRoutes({}, cRes));
assert.match(cText, /需要保留无匹配主体，并只统计真实匹配的目标/);
assert.match(cText, /误计为 1 行/);
assert.match(cText, /主体身份、目标计数键和沿途重复贡献仍须查询证明/);
assert.doesNotMatch(cText, /\|>\s*count\(/, 'must NOT fabricate unverified zero-preserving count() pipeline');
assert.doesNotMatch(cText, /->none\b/);

// 2b. Self-loop routes on real IC WASM preserve distinct roles & never emit ->none
const devSelf = await routesByDatasetSymbol(icGraph, { from: 'ic::NETWORK_DEVICE', to: 'ic::NETWORK_DEVICE' }, icInspect, contractModel);
const devSelfText = textOf(renderRoutes({}, devSelf));
assert.match(devSelfText, /->parent_device\b/);
assert.match(devSelfText, /->child_devices\b/);
assert.doesNotMatch(devSelfText, /->none\b/);

const siteSelf = await routesByDatasetSymbol(icGraph, { from: 'ic::SITE', to: 'ic::SITE' }, icInspect, contractModel);
const siteSelfText = textOf(renderRoutes({}, siteSelf));
assert.match(siteSelfText, /->parent_site\b/);
assert.match(siteSelfText, /->child_sites\b/);
assert.doesNotMatch(siteSelfText, /->none\b/);

// 2c. Conflict error on real IC WASM
await assert.rejects(
  routesByDatasetSymbol(icGraph, { from: 'ic::NETWORK_DEVICE', to: 'ic::NETWORK_PORT', intent: 'filter_source', preserve_source: true }, icInspect, contractModel),
  (err) => isRouteInputError(err) && err.parameter === 'preserve_source' && err.code === 'route-invalid-arguments',
);

console.log('[phase4] real dist/dari_ic.wasm invariants PASSED');
