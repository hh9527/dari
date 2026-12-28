import assert from 'node:assert/strict';
import {DiagnosticFailure} from '@local/dari-core';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';

const model = process.argv[2] ?? new URL('../../../dist/dari_ic.wasm', import.meta.url).pathname;
const integration = await createIntegration({model, dialect: 'Uql', checkOnly: true});
const device = 'ic::NETWORK_DEVICE as d';
const query = (steps: string, from = device) =>
  `data rows = query! { from(${from}) ${steps} }; answer tree! { Answer [] };`;

function rejected(source: string, code: string, expression: string, suggestion: RegExp) {
  assert.throws(() => integration.checkProgram(source), error => {
    assert(error instanceof DiagnosticFailure);
    const diagnostic = error.diagnostics.find(item => item.code === code);
    assert.ok(diagnostic, error.message);
    assert.equal(diagnostic.expression, expression);
    assert.match(diagnostic.suggestion ?? '', suggestion);
    return true;
  });
}

try {
  rejected(query('|> group_by(d) |> project({ip:allow_none(d.ip_address)})'),
    'predicate-policy-type', 'allow_none(d.ip_address)', /直接投影 d\.ip_address/);
  rejected(query('|> filter(starts_with(d.name, "x") |> unwrap_or(False)) |> count()'),
    'fallback-left-not-optional', 'unwrap_or(False)', /去掉默认值管线/);
  const arrayCase = 'case_when([{when:True,then:"b"}])';
  rejected(query(`|> project({x:${arrayCase}})`), 'case-when-arity', arrayCase, /case_when\(condition, yes, no\)/);

  rejected(query('|> project({id:d.id}) |> connect(deny_none($.id->site) as site) |> count()'),
    'navigation-base', '$.id', /\$->role/);
  const nestedExists = 'exists(l->attached_devices as peer, exists(peer.device_id, self_devices.device_id))';
  const left = 'data self_devices = query! { from(ic::ALL_DEVICES as d) |> project({device_id:d.device_id}) };\n';
  rejected(left + query(`|> filter(${nestedExists}) |> count()`, 'ic::PHYSICAL_LINK as l'),
    'navigation-endpoint-not-preserved', nestedExists, /顶层匹配集合/);

  const inlineQuery = 'from(ic::NETWORK_DEVICE as other) |> project({id:other.id})';
  rejected(query(`|> filter(exists(${inlineQuery})) |> count()`),
    'exists-inline-query', inlineQuery, /顶层 data right/);

  const encoded = 'ops::time_bucket(k.ts, BucketUnit::Hour)';
  rejected(query(`|> group_by({bucket:${encoded}}) |> count()`, 'ic::NETWORK_DEVICE_KPI as k'),
    'query-doc-namespace', encoded, /time_bucket\(t, BucketUnit::Hour\)/);
  rejected(query('|> group_by({bucket:time_bucket(k.ts, BucketUnit::Minute)}) |> count()', 'ic::NETWORK_DEVICE_KPI as k'),
    'query-bucket-unit', 'BucketUnit::Minute', /fixed_bucket/);
  const subnet = 'in_subnet(k.ip_address, "10.0.0.0/8")';
  rejected(query(`|> filter(${subnet}) |> count()`, 'ic::DEVICE_CPU_SAMPLES as k'),
    'projected-subnet-unsupported', subnet, /IPv4/);

  const deadQuery = query('|> project({id:d.id})');
  const checkBound = (source: string, referenced: boolean) => {
    assert.throws(() => integration.checkProgram(source), error => {
      assert(error instanceof DiagnosticFailure);
      const diagnostic = error.diagnostics.find(item => item.code === 'remote-row-bound');
      assert.ok(diagnostic, error.message);
      assert.equal(diagnostic.suggestion?.includes('可直接删除'), !referenced);
      assert.match(diagnostic.suggestion ?? '', /top\(n\)/);
      return true;
    });
  };
  checkBound(deadQuery, false);
  checkBound(deadQuery.replace('Answer []', 'Answer [Table(data=rows)]'), true);
} finally {
  await integration.close();
}
console.log('Issue #312 query diagnostics retain the failing expression and suggest valid rewrites');
