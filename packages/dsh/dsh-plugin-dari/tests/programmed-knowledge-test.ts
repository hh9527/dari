import assert from 'node:assert/strict';
import {
  buildKnowledgeFromData,
  collectProgrammedKnowledge,
  dataKnowledgeContract,
  programmedKnowledgeContract,
  derivePublishedKnowledge,
  discoverConcepts,
  knowledgePoints,
  renderWholeVocabulary,
  renderVocabularyHints,
  buildRetrievalIndex,
} from '@local/dari-model';

assert.equal(programmedKnowledgeContract, dataKnowledgeContract);
assert.equal(dataKnowledgeContract, 'ontology-knowledge-data-v1');

const data = {
  revision: 'fixture',
  entities: [{ name: 'DeviceById', entity: 'Device', representation: 'String' }],
  enums: [
    {
      name: 'AlarmSeverity',
      order_by_itag: false,
      members: [{ id: 'Critical', label: '紧急', doc: '', wire: 'critical', itag: 1, has_payload: false }],
    },
  ],
  quantities: [],
  datasets: [
    {
      id: 'device',
      description: { label: '设备清单', summary: '全部受管设备' },
      subjects: [{ entity: 'Device', field: 'id' }],
      relation_sources: [],
    },
  ],
  catalog: [
    {
      id: 'device',
      symbol: 'ic::Device::SOURCE',
      members: [{ id: 'id', kind: 'dimension', logical: 'DeviceById' }],
    },
  ],
  prepared_entities: [
    {
      id: 'device',
      table: 'T_DEVICE',
      grain: ['id'],
      extension: null,
      fields: [{ name: 'id', column: 'id', nullable: false, declared_type: 'DeviceById', time: null }],
      dimensions: [
        {
          id: 'id',
          field_name: 'id',
          computed: false,
          nullable: false,
          projectable: true,
          filterable: true,
          groupable: true,
          ops: ['Eq'],
          canonical_order: [],
          ty: 'DeviceById',
        },
      ],
      measures: [],
    },
  ],
  prepared_relations: [],
  subsets: [],
};

const publication = JSON.parse(JSON.stringify({ knowledge_contract: dataKnowledgeContract, data }));
const before = structuredClone(publication);

for (let i = 0; i < 2; i++) {
  const built = await collectProgrammedKnowledge(publication);
  assert.equal((built.graph as any).knowledge_contract, 'ontology-knowledge-v5');
  assert.deepEqual(built, buildKnowledgeFromData(data));
  const index = derivePublishedKnowledge(built.graph, undefined, built.vocabulary);
  assert.ok(index.terms.some((t) => t.key === 'datasets/device' && t.aliases.includes('设备清单')));
  assert.match(renderWholeVocabulary(index), /device/);
  const enriched = derivePublishedKnowledge(
    built.graph,
    { version: 1, items: [{ key: 'datasets/device', names: ['终端'], doc: '补充说明' }] },
    built.vocabulary,
  );
  const devTerm = enriched.terms.find((t) => t.key === 'datasets/device')!;
  assert.equal(devTerm.doc, '补充说明');
  assert.ok(devTerm.aliases.includes('终端'));
}
assert.deepEqual(publication, before);

let runtimeCalls = 0;
const workspace = {
  publishedKnowledge: publication,
  settings: { domain: 'test' } as any,
  runner: {
    send: async () => {
      runtimeCalls++;
      throw new Error('must not call runtime');
    },
  } as any,
};
assert.ok((await buildRetrievalIndex(workspace, 'fixture', () => {})).keys.has('datasets/device'));
assert.equal(runtimeCalls, 0);

for (const knowledge_contract of [
  'ontology-knowledge-javascript-v1',
  'ontology-knowledge-discovery-v1',
  'ontology-knowledge-v4',
]) {
  await assert.rejects(
    collectProgrammedKnowledge({ ...publication, knowledge_contract }),
    /Invalid data knowledge publication/,
  );
}
for (const invalid of [null, {}, { ...publication, data: null }, { knowledge_contract: dataKnowledgeContract, program: 'return {}' }]) {
  await assert.rejects(collectProgrammedKnowledge(invalid), /Invalid data knowledge publication/);
}
assert.deepEqual((await collectProgrammedKnowledge(publication)).graph.knowledge_contract, 'ontology-knowledge-v5');
console.log('pure-data knowledge: ontology-knowledge-data-v1, immutability, determinism, enrichment, rejection and no runtime fallback passed');

const baseGraph = {
  knowledge_contract: 'ontology-knowledge-v4',
  intent_contract: 'ontology-intent-v1',
  addressing: 'node-member-uri-v1',
  revision: 'fixture',
  facts: [{ key: 'datasets/device', value: {}, references: [] }],
  items: [],
};
const vocabulary = [{ key: 'datasets/device', kind: 'Dataset', name: 'device', doc: '设备清单', aliases: ['设备'], owner: null, ownerValue: null }];
const render = (terms: any[]) => renderWholeVocabulary({ terms, knowledge: baseGraph } as any);
const words = (text: string): string[] => text.split('\n').slice(1).filter(Boolean).map((line) => line.slice(2));
const term = (key: string, name: string, kind = 'Dimension', aliases: string[] = [], doc = '') => ({
  ...vocabulary[0],
  key,
  name,
  kind,
  aliases,
  doc,
});
assert.deepEqual(words(render([term('datasets/device', '设备', 'Dataset', ['终端', 'NE'], '设备清单')])).sort(), ['device', 'ne'].sort());
const collectionIndex = {
  terms: [term('datasets/fc_switch_device', 'FC_SWITCH', 'Dataset', ['ic::FC_SWITCH', 'FC_SWITCH'])],
  knowledge: { ...baseGraph, datasets: { fc_switch_device: { symbol: 'ic::FC_SWITCH' } },
    abstractDatasetUnions: new Map([['ic::ALL_DEVICES', {
      id: 'ic::ALL_DEVICES', all: 'ic::ALL_DEVICES', names: ['device'],
      relations: [{fromRole: 'disks', peer: 'ic::DISKS'}],
      members: [
        {dataset: 'server', traits: [['ic::WithDisk', 'disks'], ['ic::IsManaged', 'main_alarms']]},
        {dataset: 'storage', traits: [['ic::WithDisk', 'disks'], ['ic::source_hidden', 'hidden']]},
      ],
    }], ['ic::DISKS', {id: 'ic::DISKS', names: []}]]) },
} as any;
const collections = renderWholeVocabulary(collectionIndex);
assert.deepEqual(renderVocabularyHints(collectionIndex).split('\n').slice(1), ['- ALL_DEVICES → DISKS：WithDisk', '', '### 角色与接收者范围', '- ALL_DEVICES → DISKS：disks']);
assert.deepEqual(words(collections), ['ALL_DEVICES', 'device', 'disks', 'DISKS', 'FC_SWITCH', 'IsManaged', 'WithDisk']);
const dictionary = render([
  term('datasets/a#fields/raw_secret', 'raw_secret', 'Field'),
  term('datasets/a#dimensions/x', 'CPU'),
  term('datasets/b#dimensions/x', 'CPU'),
  term('datasets/source_EntTerminalElement', 'source_EntTerminalElement', 'Dataset', ['ic::TERMINAL_DEVICE', '终端'], '接入终端'),
  term('relations/source_EnterpriseNetworkLTP_X_TENANT_VIEW', 'source_EnterpriseNetworkLTP_X_TENANT_VIEW', 'Relation', ['ic::relations::NETWORK_PORT_BELONGS_TO_TENANT', '端口所属租户'], '端口归属'),
  term('types/disk#values/NvmeOverFabricsType', 'NvmeOverFabricsType', 'Value'),
  term('types/disk#values/Nfsv3Type', 'Nfsv3Type', 'Value'),
  term('types/disk#values/Nfsv4Type', 'Nfsv4Type', 'Value'),
  term('types/disk#values/FcoeType', 'FcoeType', 'Value'),
  term('types/port#values/RocePort', 'RocePort', 'Value'),
  term('types/dev#values/VoipDevice', 'VoipDevice', 'Value'),
  term('datasets/a#dimensions/ip_address_ipv4', 'ip_address_ipv4', 'Dimension'),
  term('datasets/a#dimensions/ipv6', 'ipv6', 'Dimension'),
  term('datasets/a#bindings/%7Bsecret%7D', '{"value":"x"}', 'Binding'),
  term('datasets/a#bindings/generated', '["sample"]', 'Binding', ['业务别名']),
  term('datasets/a#roles/role_63', 'role_63', 'Role'),
  term('types/level#values/0', '0', 'Value'),
  term('types/level#values/major', 'major', 'Value', [], '重要'),
  term('dimension_groups/' + 'a'.repeat(64), 'a'.repeat(64), 'DimensionGroup', ['ns/dimension/0']),
  term('measure_groups/' + 'b'.repeat(64), 'b'.repeat(64), 'MeasureGroup', ['流量']),
]);
const dictWords = new Set(words(dictionary));
assert.equal(words(dictionary).filter((x) => x === 'cpu').length, 1);
for (const banned of ['raw', 'ent', 'ltp', 'source', 'pv', 'me', 'co', 'ro', 'ce', 'vo', 'sv', 'ipv']) {
  assert.equal(dictWords.has(banned), false, `unexpected polluted word: ${banned}`);
}
for (const expected of ['TERMINAL_DEVICE', 'device', 'network', 'port', 'belongs', 'tenant', 'ipv4', 'ipv6', 'nvme', 'fcoe', 'roce', 'voip', 'nfsv3', 'nfsv4']) {
  assert.equal(dictWords.has(expected), true, `missing expected word: ${expected}`);
}
assert.match(dictionary, /^### 词表(?:\n- (?:[a-z][a-z0-9]*|[A-Z][A-Z0-9_]*))+$/);
assert.doesNotMatch(dictionary, /source_EntTerminalElement|source_EnterpriseNetworkLTP/);
assert.doesNotMatch(dictionary, /业务别名|secret|sample|role_63|ns\/dimension|[ab]{64}|#fields/);
assert(!words(dictionary).includes('0'));
assert(words(dictionary).includes('major'));
assert.deepEqual(words(render([term('types/a%3Ab', 'a,b;c', 'Ty', ['"quoted"', 'x\\y', 'line\nnext'], '说明')])).sort(), ['quoted', 'line', 'next'].sort());
assert.match(render([term('types/checksum#values/hex', 'c'.repeat(64), 'Value')]), /c{64}/);
assert.equal(render([]), '### 词表\n');
console.log('VA vocabulary: global deduplication, supported kinds, IDs, aliases and enum values passed');

assert.equal(
  words(render([term('types/AlarmSeverity', 'AlarmSeverity', 'Type'), term('types/AlarmSeverity#values/Critical', 'Critical', 'Value', ['紧急'])])).includes('severity'),
  true,
);
for (const name of ['port_operational_status', 'PortOperationalStatus', 'PORT_OPERATIONAL_STATUS']) {
  assert.deepEqual(words(render([term('types/' + name, name, 'Ty')])), ['operational', 'port', 'status']);
}
const split = words(render([term('datasets/CPUUsage_rate', 'CPUUsage_rate', 'Dataset')]));
assert.deepEqual(split.sort(), ['cpu', 'usage', 'rate'].sort());
assert.deepEqual(words(render([term('datasets/AB_CPU_cpu', '告警', 'Dataset', ['CPU', 'cpu', '告警严重', 'IP', 'v2'], 'description')])).sort(), ['ab', 'cpu', 'ip', 'v2'].sort());
assert.deepEqual(words(render([term('datasets/IP_by_ID_of_OS', 'IP by ID of OS', 'Dataset', ['An at in to', 'ip'])])).sort(), ['id', 'ip', 'os'].sort());

// Underscore-prefixed internal fields stay completely out of knowledge discovery;
// public dimensions backed by sanitized underscore fields anchor to their own dimension address.
const underscoreData = {
  revision: 'underscore-test',
  entities: [{ name: 'ThingById', entity: 'Thing', representation: 'String' }],
  enums: [],
  quantities: [],
  datasets: [
    {
      id: 'ds',
      description: { label: '测试集', summary: '测试集说明' },
      subjects: [{ entity: 'Thing', field: 'id' }],
      fields: [
        {
          name: '',
          column: '',
          aliases: [],
          localized_texts: [],
          descriptions: [{ kind: 'Dimension', id: 'public_label', label: '公开标签', summary: '由内部字段支撑的公开标签。' }],
        },
      ],
      relation_sources: [],
    },
  ],
  catalog: [
    {
      id: 'ds',
      symbol: 'demo::DS',
      members: [
        { id: 'id', kind: 'dimension', logical: 'ThingById' },
        { id: 'public_label', kind: 'dimension', logical: 'String' },
      ],
    },
  ],
  prepared_entities: [
    {
      id: 'ds',
      table: 'ds_tbl',
      grain: ['id'],
      extension: null,
      fields: [
        { name: 'id', column: 'id', nullable: false, declared_type: 'ThingById', time: null },
        { name: '_internal_key', column: 'internalKey', nullable: true, declared_type: 'String', time: null },
        { name: '_backed', column: 'backedCol', nullable: true, declared_type: 'String', time: null },
      ],
      dimensions: [
        {
          id: 'id',
          field_name: 'id',
          computed: false,
          nullable: false,
          projectable: true,
          filterable: true,
          groupable: true,
          ops: ['Eq'],
          canonical_order: [],
          ty: 'ThingById',
        },
        {
          id: 'public_label',
          field_name: '',
          computed: false,
          nullable: true,
          projectable: true,
          filterable: true,
          groupable: false,
          ops: ['Eq'],
          canonical_order: [],
          ty: 'String',
        },
      ],
      measures: [],
    },
  ],
  prepared_relations: [],
  subsets: [],
};
const underscoreBuilt = buildKnowledgeFromData(underscoreData);
const underscoreIndex = derivePublishedKnowledge(underscoreBuilt.graph, undefined, underscoreBuilt.vocabulary);
const dsFact = (underscoreBuilt.graph as any).facts.find((f: any) => f.key === 'datasets/ds');
assert.ok(dsFact, 'expected datasets/ds fact');
assert.equal(Object.keys(dsFact.value.fields).some((k) => k.startsWith('_')), false, 'no _ fields in dataset fact');
assert.equal(Object.keys(dsFact.value.dimensions).some((k) => k.startsWith('_')), false, 'no _ dims in dataset fact');
assert.equal(dsFact.value.members.some((m: any) => m.name.startsWith('_') || m.field.includes('#fields/_')), false, 'no _ entries in members');
assert.equal(JSON.stringify(dsFact.references).includes('#fields/_'), false, 'no _ in references');
assert.equal(JSON.stringify(dsFact.reference_sites).includes('_internal_key') || JSON.stringify(dsFact.reference_sites).includes('_backed'), false, 'no _ in reference_sites');
assert.equal(dsFact.value.dimensions.public_label.doc, '由内部字段支撑的公开标签。', 'sanitized _-backed dimension preserves Chinese doc');
const backedMember = dsFact.value.members.find((m: any) => m.name === 'public_label');
assert.equal(backedMember?.field, 'datasets/ds#dimensions/public_label', '_-backed dimension anchors to its own dimension address');
const points = knowledgePoints(underscoreIndex.knowledge);
assert.equal([...points.keys()].some((k) => k.includes('/_')), false, 'no _ points in knowledgePoints');
const discovered = discoverConcepts(underscoreIndex.knowledge, { queries: [{ entity: 'Thing', member: ['公开标签'] }] }) as any;
assert.equal(JSON.stringify(discovered).includes('_internal_key') || JSON.stringify(discovered).includes('_backed'), false, 'discoverConcepts must not leak _ fields');
assert.equal(JSON.stringify(discovered).includes('public_label'), true, 'discoverConcepts must find public_label');
const underscoreWords = words(renderWholeVocabulary(underscoreIndex));
assert.equal(underscoreWords.includes('internal'), false, 'pure _ internal field must not enter VA vocabulary');
assert.equal(underscoreWords.includes('backed'), false, '_-backed field raw name must not enter VA vocabulary');
assert.equal(underscoreWords.includes('public'), true, 'public alias on _-backed field should enter VA vocabulary');
console.log('Underscore-prefixed member exclusion and alias naming passed');
