import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchWasmGcKnowledge } from '../packages/dari-model/src/telora-model.ts';
import { buildRetrievalIndex, buildVocabularyIndex, renderWholeVocabulary, renderVocabularyHints } from '../packages/dari-model/src/retrieval.ts';
import { buildKnowledgeFromData } from '../packages/dari-model/src/programmed-knowledge.ts';
import { derivePublishedKnowledge } from '../packages/dari-model/src/published-knowledge.ts';
import { discoverConcepts } from '../packages/dari-model/src/concept-knowledge.ts';
import { readPoints } from '../packages/dari-model/src/point-knowledge.ts';
import { infoContracts } from '../packages/dari-model/src/dari-info-contract.ts';
import { renderInfo } from '../packages/dari-model/src/info-receipt.ts';
import { semanticId } from '../packages/dari-model/src/semantic-id.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.resolve(here, '../../../dist/dari_ic.wasm');

const textOf = (blocks: { text: string }[]) => blocks.map((b) => b.text).join('\n\n');

// --- 1. Synthetic unit invariants ---
const synthData = {
  revision: 'phase3-synth',
  entities: [
    { name: 'Device', entity: 'Device', representation: 'String' },
    { name: 'Port', entity: 'Port', representation: 'String' },
  ],
  enums: [
    {
      name: 'demo::PortAdminState',
      order_by_itag: false,
      members: [
        { id: 'Up', label: '启用', doc: '启用', wire: 'up', has_payload: false },
        { id: 'Off', label: '关闭', doc: '关闭', wire: 'off', has_payload: false },
      ],
    },
    {
      name: 'demo::PowerState',
      order_by_itag: false,
      members: [
        { id: 'On', label: '开启', doc: '开启', wire: 'on', has_payload: false },
        { id: 'Off', label: '断电', doc: '断电', wire: 'off', has_payload: false },
      ],
    },
  ],
  quantities: [],
  datasets: [
    {
      id: 'device',
      description: { label: '网络设备', summary: '网络设备表' },
      subjects: [{ entity: 'Device', field: 'id' }],
      fields: [],
      relation_sources: [],
    },
    {
      id: 'port',
      description: { label: '网络端口', summary: '网络端口表' },
      subjects: [{ entity: 'Port', field: 'id' }],
      fields: [],
      relation_sources: [],
    },
  ],
  catalog: [
    {
      id: 'device',
      symbol: 'demo::NETWORK_DEVICE',
      members: [
        { id: 'id', kind: 'dimension', logical: 'Device' },
        { id: 'label', kind: 'dimension', logical: 'String' },
        { id: 'power_state', kind: 'dimension', logical: 'demo::PowerState' },
        { id: 'cpu_usage', kind: 'measure', logical: 'Percent' },
        { id: 'cpu_usage_alt', kind: 'measure', logical: 'Percent' },
      ],
    },
    {
      id: 'port',
      symbol: 'demo::NETWORK_PORT',
      members: [
        { id: 'id', kind: 'dimension', logical: 'Port' },
        { id: 'admin_state', kind: 'dimension', logical: 'demo::PortAdminState' },
      ],
    },
  ],
  prepared_entities: [
    {
      id: 'device',
      table: 'device_tbl',
      grain: ['id'],
      extension: null,
      fields: [
        { name: 'id', column: 'id', nullable: false, declared_type: 'Device', time: null },
        { name: 'label', column: 'label', nullable: true, declared_type: 'String', time: null },
        { name: 'power_state', column: 'power_state', nullable: true, declared_type: 'demo::PowerState', time: null },
        { name: 'cpu_usage', column: 'cpu_usage', nullable: true, declared_type: 'Percent', time: null },
        { name: 'cpu_usage_alt', column: 'cpu_usage_alt', nullable: true, declared_type: 'Percent', time: null },
      ],
      dimensions: [
        { id: 'id', field_name: 'id', computed: false, nullable: false, projectable: true, filterable: true, groupable: true, orderable: true, ops: ['Eq'], canonical_order: [], ty: 'Device' },
        { id: 'label', field_name: 'label', computed: false, nullable: true, projectable: true, filterable: true, groupable: false, orderable: false, ops: ['Eq'], canonical_order: [], ty: 'String' },
        { id: 'power_state', field_name: 'power_state', computed: false, nullable: true, projectable: true, filterable: true, groupable: true, orderable: false, ops: ['Eq'], canonical_order: [], ty: 'demo::PowerState' },
      ],
      measures: [
        { id: 'cpu_usage', field_name: 'cpu_usage', aggregate: 'Avg', distinct: false, metric: 'cpu_utilization', allowed_reductions: ['Mean', 'Min', 'Max'], additive: false, additive_axes: ['id'], unit: 'Percent' },
        { id: 'cpu_usage_alt', field_name: 'cpu_usage_alt', aggregate: 'Avg', distinct: false, metric: 'cpu_utilization', allowed_reductions: ['Mean'], additive: false, additive_axes: [], unit: 'Percent' },
      ],
    },
    {
      id: 'port',
      table: 'port_tbl',
      grain: ['id'],
      extension: null,
      fields: [
        { name: 'id', column: 'id', nullable: false, declared_type: 'Port', time: null },
        { name: 'admin_state', column: 'admin_state', nullable: true, declared_type: 'demo::PortAdminState', time: null },
      ],
      dimensions: [
        { id: 'id', field_name: 'id', computed: false, nullable: false, projectable: true, filterable: true, groupable: true, orderable: true, ops: ['Eq'], canonical_order: [], ty: 'Port' },
        { id: 'admin_state', field_name: 'admin_state', computed: false, nullable: true, projectable: true, filterable: true, groupable: true, orderable: false, ops: ['Eq'], canonical_order: [], ty: 'demo::PortAdminState' },
      ],
      measures: [],
    },
  ],
  prepared_relations: [
    {
      id: 'demo::relations::PORT_OF_DEVICE',
      symbol: 'demo::relations::PORT_OF_DEVICE',
      label: 'PORT_OF_DEVICE',
      summary: 'port -> device',
      from_dataset: 'port',
      to_dataset: 'device',
      from_cardinality: 'Many0',
      to_cardinality: 'Optional',
      kind: 'disj',
      has_guard: true,
      nav_from_role: 'device',
      nav_to_role: 'ports',
    },
    {
      id: 'demo::relations::PRIORITY_LINK',
      symbol: 'demo::relations::PRIORITY_LINK',
      label: 'PRIORITY_LINK',
      summary: 'device -> port',
      from_dataset: 'device',
      to_dataset: 'port',
      from_cardinality: 'Many0',
      to_cardinality: 'Optional',
      kind: 'priority',
      has_guard: false,
      nav_from_role: 'preferred_port',
    },
  ],
  subsets: [],
};

const synthBuilt = buildKnowledgeFromData(synthData);
const synthIndex = derivePublishedKnowledge(synthBuilt.graph, undefined, synthBuilt.vocabulary);
const synthGraph = synthIndex.knowledge;

// Authoritative measure/dimension/relation propagation check
const synthMeasureFact = synthGraph.datasets.device.measures.cpu_usage;
assert.equal(synthMeasureFact.metric, 'cpu_utilization');
assert.deepEqual(synthMeasureFact.allowed_reductions, ['Mean', 'Min', 'Max']);
assert.deepEqual(synthMeasureFact.additive_axes, ['id']);
assert.equal(synthGraph.datasets.device.dimensions.label.orderable, false);
assert.equal(synthGraph.relations['demo::relations::PORT_OF_DEVICE'].relation_kind, 'disj');
assert.equal(synthGraph.relations['demo::relations::PORT_OF_DEVICE'].has_guard, true);
assert.equal(synthGraph.relations['demo::relations::PRIORITY_LINK'].relation_kind, 'priority');

// Measure card checks
const mPts = readPoints(synthGraph, { ids: [semanticId('datasets/device#measures/cpu_usage')] });
mPts.items[0].dari = { symbol: 'cpu_usage', dataset: 'demo::NETWORK_DEVICE', type: 'Option(Percent)', measure: { metric: 'cpu_utilization', quant: 'Percent' } };
const mText = textOf(renderInfo({}, { data: mPts }));
assert.match(mText, /metric = cpu_utilization/);
assert.match(mText, /声明允许归约 = avg, min, max/);
assert.match(mText, /不提供 sum/);
assert.match(mText, /可加轴 = id/);
assert.match(mText, /不能单凭此项推荐 sum/);
assert.match(mText, /需条件证明/);
assert.match(mText, /cpu_usage_alt/);
assert.doesNotMatch(mText, /from_union!/);

// Dimension card checks (Eq-only, non-groupable, non-orderable, nullable)
const dPts = readPoints(synthGraph, { ids: [semanticId('datasets/device#dimensions/label')] });
dPts.items[0].dari = { symbol: 'label', dataset: 'demo::NETWORK_DEVICE', type: 'Option(String)', capabilities: { projectable: true, filterable: true, groupable: false, orderable: false, filters: ['Eq'] } };
const dText = textOf(renderInfo({}, { data: dPts }));
assert.match(dText, /filters = Eq/);
assert.match(dText, /仅声明 Eq 精确匹配/);
assert.match(dText, /未声明 group_by 授权/);
assert.match(dText, /未声明 order_by 授权/);
assert.match(dText, /三值逻辑/);

// Relation card checks (disj must NEVER mention "优先")
const rPts = readPoints(synthGraph, {
  ids: [
    semanticId('relations/' + encodeURIComponent('demo::relations::PORT_OF_DEVICE')),
    semanticId('relations/' + encodeURIComponent('demo::relations::PRIORITY_LINK')),
  ],
});
rPts.items[0].dari = { symbol: 'demo::relations::PORT_OF_DEVICE', from: 'demo::NETWORK_PORT', to: 'demo::NETWORK_DEVICE', fromCardinality: 'Many0', toCardinality: 'Optional', fromRole: 'device', toRole: 'ports' };
rPts.items[1].dari = { symbol: 'demo::relations::PRIORITY_LINK', from: 'demo::NETWORK_DEVICE', to: 'demo::NETWORK_PORT', fromCardinality: 'Many0', toCardinality: 'Optional', fromRole: 'preferred_port' };
const disjCard = textOf(renderInfo({}, { data: { items: [rPts.items[0]] } }));
assert.match(disjCard, /析取多条件（disj）/);
assert.match(disjCard, /模型守卫/);
assert.equal(disjCard.includes('优先'), false, `disj relation card must never say 优先:\n${disjCard}`);
const prioCard = textOf(renderInfo({}, { data: { items: [rPts.items[1]] } }));
assert.match(prioCard, /优先级链（priority）/);
assert.match(prioCard, /优先/);

// Value / Term card checks
const offTypeKey = Object.keys(synthGraph.types).find((k) => k.includes('PortAdminState'))!;
const vPts = readPoints(synthGraph, { ids: [semanticId(`types/${encodeURIComponent(offTypeKey)}#values/Off`)] });
vPts.items[0].dari = { symbol: 'Off', type: 'demo::PortAdminState' };
const vText = textOf(renderInfo({}, { data: vPts }));
assert.match(vText, /所属域 `demo::PortAdminState`/);
assert.match(vText, /admin_state/);
assert.match(vText, /可空/);
assert.match(vText, /缺失值/);

// Structured vocabulary & discover roundtrip checks
const synthVocab = buildVocabularyIndex(synthIndex);
assert.ok(synthVocab.metrics.some((m) => m.metric === 'cpu_utilization'));
assert.ok(synthVocab.roles.some((r) => r.owner === 'NETWORK_DEVICE' && r.target === 'NETWORK_PORT' && r.role === 'ports'));
assert.equal(synthVocab.domains.length, 2, 'two domains sharing Off must remain distinct');

const synthWords = new Set(renderWholeVocabulary(synthIndex).split('\n').filter((s) => s.startsWith('- ')).map((s) => s.slice(2)));
for (const expected of ['NETWORK_DEVICE', 'NETWORK_PORT', 'cpu_utilization', 'ports', 'up', 'on', 'off']) {
  assert.ok(synthWords.has(expected), `synth vocab missing ${expected}`);
}
const synthHints = renderVocabularyHints(synthIndex);
assert.match(synthHints, /NETWORK_DEVICE → NETWORK_PORT：ports/);
assert.match(synthHints, /cpu_utilization：NETWORK_DEVICE\.cpu_usage/);
assert.match(synthHints, /PortAdminState：.*Off\(关闭\)/);
assert.match(synthHints, /PowerState：.*Off\(断电\)/);

// discoverConcepts: metric name & role name
const byMetric = discoverConcepts(synthGraph, { queries: [{ entity: 'cpu_utilization' }] }).queries[0];
assert.ok(byMetric.results.some((r) => r.entries.some((e) => e.id.endsWith('/cpu_usage'))), 'discover by metric cpu_utilization must find cpu_usage');
const byEntityMetric = discoverConcepts(synthGraph, { queries: [{ entity: 'NETWORK_DEVICE', member: ['cpu_utilization'] }] }).queries[0];
assert.ok(byEntityMetric.results.some((r) => r.entries.some((e) => e.id.endsWith('/cpu_usage'))), 'discover by entity+metric must find cpu_usage');
const byRole = discoverConcepts(synthGraph, { queries: [{ entity: 'ports' }] }).queries[0];
assert.ok(byRole.datasets.some((id) => id.endsWith('/device')), 'discover by role ports must surface owning dataset device');

console.log('[phase3] synthetic unit invariants PASSED');

// --- 2. Real dist/dari_ic.wasm checks ---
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

const readIcCard = (ids: string[], detail: 'brief' | 'full' = 'full') => {
  const data = readPoints(icGraph, { ids });
  const points = data.items.map((item) => {
    const p: Record<string, unknown> = { id: item.id, kind: item.kind };
    for (const k of ['dataset', 'dimension', 'measure', 'relation']) {
      if (item[k] !== undefined) p[k] = item[k];
    }
    return p;
  });
  const contracts = infoContracts(contractModel, points);
  for (const item of data.items) {
    if (contracts[item.id]) item.dari = contracts[item.id];
  }
  return textOf(renderInfo({ ids, detail }, { detail, data }));
};

// SERVER_KPI.cpu_usage
const cpuText = readIcCard([semanticId('datasets/server_kpi#measures/cpu_usage')]);
assert.match(cpuText, /metric = cpu_utilization/);
assert.match(cpuText, /声明允许归约 = avg, min, max/);
assert.match(cpuText, /不提供 sum/);
assert.match(cpuText, /需条件证明/);
assert.doesNotMatch(cpuText, /from_union!/);

// SERVER_KPI.system_power
const pwrText = readIcCard([semanticId('datasets/server_kpi#measures/system_power')]);
assert.match(pwrText, /metric = power_watts/);
assert.match(pwrText, /可加轴 = res_id/);
assert.match(pwrText, /不能单凭此项推荐 sum/);
assert.match(pwrText, /average_power/);
assert.match(pwrText, /peak_power/);

// SERVER_KPI brief vs full + grain vs identity distinction
const skFull = readIcCard([semanticId('datasets/server_kpi')], 'full');
const skBrief = readIcCard([semanticId('datasets/server_kpi')], 'brief');
assert.match(skFull, /grain.*res_id.*ts|res_id.*ts/s);
assert.match(skFull, /主体身份键（subject）为 `res_id`/);
assert.match(skBrief, /成员概览/);
assert.match(skBrief, /detail:"full"/);
assert.ok(skBrief.length < skFull.length, `brief (${skBrief.length}) should be shorter than full (${skFull.length})`);

// STORAGE_FC_SWITCH extension card
const fcText = readIcCard([semanticId('datasets/storage_fc_switch')]);
assert.match(fcText, /Extension/);
assert.match(fcText, /port_count/);
assert.match(fcText, /父集不自动获得这些字段/);

// Real vocab & discover roundtrip
const icWords = new Set(renderWholeVocabulary(icIndex).split('\n').filter((s) => s.startsWith('- ')).map((s) => s.slice(2)));
for (const expected of ['cpu_utilization', 'power_watts', 'ports', 'SERVER_KPI', 'NETWORK_DEVICE']) {
  assert.ok(icWords.has(expected), `IC vocab missing ${expected}`);
}
const icHints = renderVocabularyHints(icIndex);
assert.match(icHints, /cpu_utilization：[^\n]*SERVER_KPI\.cpu_usage/);
assert.doesNotMatch(icHints, /：none\b/);
assert.match(icHints, /NETWORK_DEVICE → [^\n]*ports/);

const icByMetric = discoverConcepts(icGraph, { queries: [{ entity: 'cpu_utilization' }] }).queries[0];
assert.ok(icByMetric.results.some((r) => r.entries.some((e) => e.id.endsWith('/cpu_usage'))), 'IC discover cpu_utilization must hit cpu_usage');
const icByRole = discoverConcepts(icGraph, { queries: [{ entity: 'ports' }] }).queries[0];
assert.ok(icByRole.datasets.some((id) => id.includes('network_device')), 'IC discover ports must hit network_device');

console.log('[phase3] real dist/dari_ic.wasm invariants PASSED');
