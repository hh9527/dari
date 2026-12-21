import assert from 'node:assert/strict';
import {
  buildKnowledgeFromData,
  collectProgrammedKnowledge,
  dataKnowledgeContract,
  programmedKnowledgeContract,
  derivePublishedKnowledge,
  renderWholeVocabulary,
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
const words = (text: string): string[] => text.split('\n\n### 解释词表\n')[0].split('\n').slice(1).filter(Boolean).map((line) => line.slice(2));
const term = (key: string, name: string, kind = 'Field', aliases: string[] = [], doc = '') => ({
  ...vocabulary[0],
  key,
  name,
  kind,
  aliases,
  doc,
});
assert.deepEqual(words(render([term('datasets/device', '设备', 'Dataset', ['终端', 'NE'], '设备清单')])).sort(), ['device', 'ne'].sort());
assert.match(render([term('datasets/device', '设备', 'Dataset', ['终端', 'NE'], '设备清单')]), /### 解释词表\n- 设备,终端,NE:设备清单/);
const dictionary = render([
  term('datasets/a#fields/x', 'CPU'),
  term('datasets/a#dimensions/x', 'CPU'),
  term('datasets/b#fields/x', 'CPU'),
  term('datasets/a#bindings/%7Bsecret%7D', '{"value":"x"}', 'Binding'),
  term('datasets/a#bindings/generated', '["sample"]', 'Binding', ['业务别名']),
  term('datasets/a#roles/role_63', 'role_63', 'Role'),
  term('types/level#values/0', '0', 'Value'),
  term('types/level#values/major', 'major', 'Value', [], '重要'),
  term('dimension_groups/' + 'a'.repeat(64), 'a'.repeat(64), 'DimensionGroup', ['ns/dimension/0']),
  term('measure_groups/' + 'b'.repeat(64), 'b'.repeat(64), 'MeasureGroup', ['流量']),
]);
assert.equal(words(dictionary).filter((x) => x === 'cpu').length, 1);
assert.doesNotMatch(dictionary, /业务别名|secret|sample|role_63|ns\/dimension|[ab]{64}|#fields/);
assert.match(dictionary, /- major:重要/);
assert(!words(dictionary).includes('0'));
assert(words(dictionary).includes('major'));
assert.deepEqual(words(render([term('types/a%3Ab', 'a,b;c', 'Ty', ['"quoted"', 'x\\y', 'line\nnext'], '说明')])).sort(), ['quoted', 'line', 'next'].sort());
assert.match(render([term('types/checksum#values/hex', 'c'.repeat(64), 'Value')]), /c{64}/);
assert.equal(render([]), '### 词表\n\n\n### 解释词表\n');
console.log('VA vocabulary: global deduplication, supported kinds, IDs, aliases and enum values passed');

assert.equal(
  words(render([term('types/AlarmSeverity', 'AlarmSeverity', 'Type'), term('types/AlarmSeverity#values/Critical', 'Critical', 'Value', ['紧急'])])).includes('severity'),
  true,
);
const split = words(render([term('datasets/CPUUsage_rate', 'CPUUsage_rate', 'Dataset')]));
assert.deepEqual(split.sort(), ['cpu', 'usage', 'rate'].sort());
assert.deepEqual(words(render([term('datasets/AB_CPU_cpu', '告警', 'Dataset', ['CPU', 'cpu', '告警严重', 'IP', 'v2'], 'description')])).sort(), ['ab', 'cpu', 'ip'].sort());
assert.deepEqual(words(render([term('datasets/IP_by_ID_of_OS', 'IP by ID of OS', 'Dataset', ['An at in to', 'ip'])])).sort(), ['id', 'ip', 'os'].sort());
