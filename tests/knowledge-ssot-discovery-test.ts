import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import type {ModelCheckPort} from '../packages/dari-core/src/index.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';
import {infoContracts} from '../packages/dari-model/src/dari-info-contract.ts';
import {routesByDatasetSymbol} from '../packages/dari-model/src/dataset-routes.ts';
import {discoverConcepts, renderConcepts} from '../packages/dari-model/src/concept-knowledge.ts';
import {renderInfo} from '../packages/dari-model/src/info-receipt.ts';
import {renderRoutes} from '../packages/dari-model/src/navigation-receipt.ts';
import {type SemanticGraph} from '../packages/dari-model/src/knowledge-graph.ts';

const {model: baseModel} = createFixtureModel();
const strT = {kind: 'scalar' as const, name: 'String'};
const optStrT = {kind: 'option' as const, inner: strT};
const statusT = {
  kind: 'nominal' as const,
  name: 'demo::HealthStatus',
  inner: strT,
  displayName: 'demo::HealthStatus',
  codec: {
    encode: (v: unknown) => v,
    decode: (v: unknown) => v,
    variants: ['Healthy', 'Degraded', 'Critical'],
    variantLabels: {Healthy: '正常', Degraded: '亚健康', Critical: '异常'},
    operations: ['Eq', 'Ne'],
  },
};
const mbT = {
  kind: 'nominal' as const,
  name: 'MB',
  inner: {kind: 'scalar' as const, name: 'Float'},
  conversionUnit: {symbol: 'MB', quantity: 'data_size', scale: 1_000_000},
  codec: {encode: (v: unknown) => v, decode: (v: unknown) => v, operations: ['Eq', 'Lt', 'Gt']},
};
const caps = {projectable: true, groupable: true, orderable: true, filters: ['Eq', 'Ne']};

const dsDevice = {
  kind: 'dataset' as const,
  id: 'device',
  symbol: 'demo::Device::SOURCE',
  rowType: 'demo::Device',
  identityKeys: ['device_id'],
  grainKeys: ['device_id'],
  identityTargets: [{member: 'device_id', role: 'record' as const, logical: 'demo::DeviceId'}],
  members: {
    device_id: {kind: 'dimension' as const, id: 'device_id', symbol: 'device_id', owner: 'device', type: strT, capabilities: caps},
    health: {kind: 'dimension' as const, id: 'health', symbol: 'health', owner: 'device', type: statusT, capabilities: caps},
    memory_mb: {kind: 'dimension' as const, id: 'memory_mb', symbol: 'memory_mb', owner: 'device', type: mbT, capabilities: caps},
  },
};
const dsServer = {
  kind: 'dataset' as const,
  id: 'server',
  symbol: 'demo::Server::SOURCE',
  rowType: 'demo::Server',
  identityKeys: ['server_id'],
  grainKeys: ['server_id'],
  identityTargets: [{member: 'server_id', role: 'record' as const, logical: 'demo::ServerId'}],
  members: {
    server_id: {kind: 'dimension' as const, id: 'server_id', symbol: 'server_id', owner: 'server', type: strT, capabilities: caps},
  },
};
const dsPort = {
  kind: 'dataset' as const,
  id: 'port',
  symbol: 'demo::Port::SOURCE',
  rowType: 'demo::Port',
  identityKeys: ['port_id'],
  grainKeys: ['port_id'],
  identityTargets: [
    {member: 'port_id', role: 'record' as const, logical: 'demo::PortId'},
    {member: 'ref_device', role: 'reference' as const, logical: 'demo::DeviceId'},
  ],
  members: {
    port_id: {kind: 'dimension' as const, id: 'port_id', symbol: 'port_id', owner: 'port', type: strT, capabilities: caps},
    ref_device: {kind: 'dimension' as const, id: 'ref_device', symbol: 'ref_device', owner: 'port', type: optStrT, capabilities: caps},
  },
};
const dsSite = {
  kind: 'dataset' as const,
  id: 'site',
  symbol: 'demo::Site::SOURCE',
  rowType: 'demo::Site',
  identityKeys: ['site_id'],
  grainKeys: ['site_id'],
  identityTargets: [{member: 'site_id', role: 'record' as const, logical: 'demo::SiteId'}],
  members: {
    site_id: {kind: 'dimension' as const, id: 'site_id', symbol: 'site_id', owner: 'site', type: strT, capabilities: caps},
  },
};

const abstractUnion = {
  id: 'demo::AbstractAsset',
  rowType: 'demo::AbstractAsset',
  all: 'demo::AbstractAsset::ALL',
  identityKeys: ['asset_id'],
  names: ['asset_id'],
  datasets: ['device', 'server'],
  members: [
    {dataset: 'device', fields: [['asset_id', 'device_id']]},
    {dataset: 'server', fields: [['asset_id', 'server_id']]},
  ],
  relations: [
    {
      symbol: 'demo::ASSET_AT_SITE',
      fromRole: 'site',
      toRole: 'assets',
      peer: 'site',
      cardinality: {from: 'Many0', to: 'Optional'},
      members: [
        {dataset: 'device', relation: 'demo::DEVICE_SITE'},
        {dataset: 'server', relation: '', absent: true},
      ],
    },
  ],
};

const contractModel: ModelCheckPort = {
  ...baseModel,
  datasets: {
    [dsDevice.symbol]: dsDevice,
    [dsServer.symbol]: dsServer,
    [dsPort.symbol]: dsPort,
    [dsSite.symbol]: dsSite,
  },
  types: {
    ...baseModel.types,
    'demo::HealthStatus': statusT,
  },
  relations: {
    'demo::PORT_DEVICE': {
      kind: 'relation', id: 'port_device', symbol: 'demo::PORT_DEVICE',
      from: 'port', to: 'device', fromCardinality: 'Many0', toCardinality: 'One',
      fromRole: 'device', toRole: 'ports',
    },
    'demo::DEVICE_SITE': {
      kind: 'relation', id: 'device_site', symbol: 'demo::DEVICE_SITE',
      from: 'device', to: 'site', fromCardinality: 'Many0', toCardinality: 'Optional',
      fromRole: 'site', toRole: 'devices',
    },
  },
  abstractDatasetUnions: new Map([
    [abstractUnion.id, abstractUnion],
    [abstractUnion.all, abstractUnion],
  ]),
};

const graph: SemanticGraph = {
  datasets: {
    device: {names: ['网络设备', 'Device'], dimensions: {health: {field: 'health'}}},
    server: {names: ['服务器', 'Server']},
    port: {names: ['端口', 'Port']},
    site: {names: ['站点', 'Site']},
  },
  relations: {
    port_device: {
      from_dataset: 'datasets/port',
      to_dataset: 'datasets/device',
      cardinality: {from: 'Many0', to: 'One'},
      nav_from_role: 'device',
      nav_to_role: 'ports',
    },
    device_site: {
      from_dataset: 'datasets/device',
      to_dataset: 'datasets/site',
      cardinality: {from: 'Many0', to: 'Optional'},
      nav_from_role: 'site',
      nav_to_role: 'devices',
    },
  },
  types: {},
  tools: {},
  items: [
    {key: 'datasets/device', names: ['网络设备', 'Device'], doc: '网络设备表'},
    {key: 'datasets/server', names: ['服务器', 'Server'], doc: '服务器表'},
    {key: 'datasets/port', names: ['端口', 'Port'], doc: '网络端口表'},
    {key: 'datasets/site', names: ['站点', 'Site'], doc: '站点表'},
  ],
  abstractDatasetUnions: new Map([
    [abstractUnion.id, abstractUnion],
    [abstractUnion.all, abstractUnion],
  ]),
};

// 1. In-process contractModel resolution in guidedTools triggers ZERO fallback IPC calls
let ipcCalls = 0;
const markdown = registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.md')) return nextLoad(url, context);
    const text = readFileSync(new URL(url), 'utf8');
    return {format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(text)}`};
  },
});
const {guidedTools} = await import('../packages/dsh/dsh-plugin-dari/src/guided-tools.ts');
markdown.deregister();

const knowledge = {
  ensureWorkspace: () => ({modelHash: 'test-hash',settings:{domain:'demo'}}),
  ensureIndex: async () => ({knowledge: graph, contractModel}),
} as unknown as Parameters<typeof guidedTools>[1];
const tools = guidedTools([], knowledge, new Map(), async () => {
  ipcCalls++;
  throw new Error('Fallback IPC must not be called when contractModel is attached to index');
});
const exec = {} as any;
const infoTool = tools.find(t => t.name === 'dari_kg_info')!;
const discoverTool = tools.find(t => t.name === 'dari_kg_discover')!;
const routesTool = tools.find(t => t.name === 'dari_kg_routes')!;

const portInfo = await infoTool.execute({ids: ['demo::Port::SOURCE']} as never, exec);
const portText = infoTool.output.render({ids: ['demo::Port::SOURCE']} as never, portInfo as never)[0].text;
assert.match(portText, /### 行证据与引用桥接/);
assert.match(portText, /ref_device.*reference.*deny_none.*demo::Device::SOURCE/);
assert.match(portText, /### 关系导航/);
assert.match(portText, /node->device.*demo::Device::SOURCE/);

const catalogInfo = await infoTool.execute({ids: ['help::demo::DATASETS']} as never, exec);
const catalogText = infoTool.output.render({ids: ['help::demo::DATASETS']} as never, catalogInfo as never)[0].text;
assert.match(catalogText, /demo::Device::SOURCE/);

const devInfo = await infoTool.execute({ids: ['demo::Device::SOURCE']} as never, exec);
const devText = infoTool.output.render({ids: ['demo::Device::SOURCE']} as never, devInfo as never)[0].text;
assert.match(devText, /取值 Healthy\(正常\) \/ Degraded\(亚健康\) \/ Critical\(异常\)/);
assert.match(devText, /可换算 .*GB/);
assert.match(devText, /需显式 `deny_none`\/`allow_none`/);

const siteInfo = await infoTool.execute({ids: ['demo::Site::SOURCE']} as never, exec);
const siteText = infoTool.output.render({ids: ['demo::Site::SOURCE']} as never, siteInfo as never)[0].text;
assert.match(siteText, /无此关系：`demo::Server::SOURCE`/);

// 2. dari_kg_routes renders navigation skeleton, referenceBridges, and unionCoverage
const routeRes = await routesTool.execute({from: 'demo::Port::SOURCE', to: 'demo::Site::SOURCE'} as never, exec);
const routeText = routesTool.output.render({from: 'demo::Port::SOURCE', to: 'demo::Site::SOURCE'} as never, routeRes as never)[0].text;
assert.match(routeText, /### 行证据桥接提示/);
assert.match(routeText, /deny_none\(node\.ref_device\).*\$->site/);
assert.match(routeText, /导航链：`demo::Port::SOURCE` ->device \(demo::Device::SOURCE\) ->site \(demo::Site::SOURCE\)/);
assert.match(routeText, /`allow_none` 保留无匹配主体或 `deny_none` 仅保留有匹配主体/);
assert.doesNotMatch(routeText, /导航骨架：.*deny_none/);

const unionRoute = await routesByDatasetSymbol(
  graph,
  {from: 'demo::AbstractAsset::ALL', to: 'demo::Site::SOURCE'},
  async points => infoContracts(contractModel, points),
  contractModel,
);
const unionRouteText = renderRoutes({}, unionRoute)[0].text;
assert.match(unionRouteText, /联合覆盖提示：已建模：`demo::Device::SOURCE`，明确无此关系：`demo::Server::SOURCE`/);

// 3. dari_kg_discover reports unmatched terms and near-candidate public symbols
const missArgs = {queries: [{entity: 'devce'}]};
const missRes = await discoverTool.execute(missArgs as never, exec);
const missText = discoverTool.output.render(missArgs as never, missRes as never)[0].text;
assert.match(missText, /未找到匹配项。/);
assert.match(missText, /未命中项：entity: devce/);
assert.match(missText, /相近候选：.*demo::Device::SOURCE/);
assert.match(missText, /help::demo::DATASETS/);

const directMiss = discoverConcepts(graph, {queries: [{entity: 'devce'}]});
assert.ok(directMiss.queries[0].nearCandidates?.some(c => c.id === 'datasets/device'));
const directMissText = renderConcepts({}, {data: directMiss})[0].text;
assert.match(directMissText, /未命中项：entity: devce/);

assert.equal(ipcCalls, 0, 'Expected zero fallback IPC calls when contractModel is present');

// Ensure renderInfo works with standalone Dataset contract directly
const rawPort = infoContracts(contractModel, [{id: 'datasets/port', kind: 'Dataset', dataset: 'port'}]);
assert.equal((rawPort['datasets/port'] as any).evidenceTargets?.[0]?.member, 'ref_device');
assert.ok(renderInfo({}, {data: {items: [{id: 'datasets/port', kind: 'Dataset', dataset: 'port', dari: rawPort['datasets/port'], facts: {}}]}} as any)[0].text.includes('ref_device'));

console.log('Knowledge SSOT (zero-IPC) and query-oriented discovery tests passed');
