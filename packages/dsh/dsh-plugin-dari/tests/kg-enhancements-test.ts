import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sharedTypes} from '@local/dari-core';
import {createTools} from '../src/tools.ts';
import {guidedTools} from '../src/guided-tools.ts';
import {createManuals} from '../src/help-files.ts';

const root = mkdtempSync(join(tmpdir(), 'dari-kg-'));
const graph: any = {
  datasets: {
    storage_device: {names: ['存储设备'], subjects: [], fields: {id: {}}, dimensions: {}, measures: {}},
    site: {names: ['站点'], subjects: [], fields: {id: {}}, dimensions: {}, measures: {}},
  },
  entities: {},
  types: {
    NetworkSlotFunctionType: {names: ['插槽功能类型']},
  },
  relations: {
    storage_device_site: {from_dataset: 'datasets/storage_device', to_dataset: 'datasets/site'},
  },
  tools: {},
  items: [],
};
const knowledge = {
  ensureWorkspace: () => ({root, modelHash: 'test', settings: {workspaceRoot: root,domain:'ic'}}),
  ensureIndex: async () => ({knowledge: graph, canonicalTypeIds: new Map()}),
} as any;
const definitions = createTools({
  knowledge,
  va: {async ask() { return {helper: 't', messageId: 'm', answer: 'ok'}; }} as any,
  timeContext: {zones: new Map()} as any,
  log() {},
  config: undefined,
});
const requestContracts = async (points: any[]) => {
  const out: Record<string, any> = {};
  for (const p of points) {
    if (p.kind === 'Symbol' && p.symbol) {
      const short = p.symbol.split('::').at(-1);
      if (short && Object.hasOwn(sharedTypes, short)) {
        const t = sharedTypes[short];
        out[p.id] = {typeContract: {type: t.name, typeSymbol: t.name, ...(t.conversionUnit ? {conversionUnit: t.conversionUnit} : {}), representation: t.inner?.name}};
        continue;
      }
    }
    if (p.relation === 'storage_device_site') {
      out[p.id] = {
        symbol: 'ic::relations::STORAGE_DEVICE_SITE',
        from: 'ic::STORAGE_DEVICE',
        to: 'ic::SITE',
        fromRole: 'site',
        toRole: 'storage_devices',
        fromCardinality: 'Many0',
        toCardinality: 'Optional',
      };
    }
    if (p.type === 'types/NetworkSlotFunctionType') out[p.id] = {typeSymbol: 'ic::NetworkSlotFunctionType', variants: ['ic::NetworkSlotFunctionType::MainBoard']};
    if (p.dataset === 'storage_device') out[p.id] = {dataset: 'ic::STORAGE_DEVICE'};
    if (p.dataset === 'site') out[p.id] = {dataset: 'ic::SITE'};
  }
  return out;
};
const tools = guidedTools(definitions, knowledge, createManuals(), requestContracts);
const exec = {callId: 'c1', agent: {session: {id: 's1'}}} as any;
const info = async (ids: string[]) => (tools.find(t => t.name === 'dari_kg_info')!.execute({ids} as never, exec)) as Promise<any>;

try {
  const r1 = await info(['help::UNITS', 'help::ic::UNITS', 'help::ic::TYPES', 'help::ic::RELATIONS', 'help::ic::DATASETS', 'help::DATASETS', 'help::TYPES', 'help::RELATIONS']);
  assert.equal(r1.data.manuals.length, 5);
  assert.match(r1.data.manuals[0].body, /MB\(Float\)/);
  assert.doesNotMatch(r1.data.manuals[0].body, /ic::MB/);
  assert.match(r1.data.manuals[2].body, /ic::NetworkSlotFunctionType/);
  assert.match(r1.data.manuals[3].body, /ic::relations::STORAGE_DEVICE_SITE/);
  assert.match(r1.data.manuals[4].body, /\| `ic::STORAGE_DEVICE` \|/);
  assert.match(r1.data.manuals[4].body, /STORAGE_DEVICE -> SITE \[dir=both, taillabel="storage_devices 0\.\.\*", headlabel="site 0\.\.1"\]/);
  assert.deepEqual(r1.data.errors.map((e:any)=>e.id), ['help::DATASETS','help::TYPES','help::RELATIONS']);

  const r2 = await info(['BytesPerSecond', 'ic::MB']);
  assert.deepEqual(r2.data.errors, []);
  assert.equal(r2.data.items.length, 2);

  const r3 = await info(['ops::STORAGE_DEVICE_SITE', 'ic::SlotFunctionType']);
  const opsErr = r3.data.errors.find((e: any) => e.id === 'ops::STORAGE_DEVICE_SITE')!.error;
  assert.match(opsErr, /dari_kg_routes/);
  assert.match(opsErr, /->role/);
  assert.match(r3.data.errors.find((e: any) => e.id === 'ic::SlotFunctionType')!.error, /NetworkSlotFunctionType/);

  console.log('dsh-plugin-dari KG catalogs, Quant lookup and symbol suggestions passed');
} finally {
  definitions.dispose();
  rmSync(root, {recursive: true, force: true});
}
