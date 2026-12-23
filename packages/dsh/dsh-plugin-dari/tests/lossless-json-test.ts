import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKnowledge, openModel } from '@local/dari-model';
import { infoContracts } from '../../../dari-model/src/dari-info-contract.ts';
import { createManuals } from '../src/help-files.ts';
import { guidedTools } from '../src/guided-tools.ts';
import { assertLosslessJson, findNonLosslessJson, sanitizeLosslessJson } from '../src/lossless-json.ts';

// 1. Pure lossless-JSON unit tests.
assertLosslessJson({ ok: true, nested: [1, 'two', false, null, { x: 3.5 }] });
assert.deepEqual(findNonLosslessJson({ a: 1, b: undefined, c: [{ d: undefined }] }), [
  '$.b: undefined',
  '$.c[0].d: undefined',
]);
assert.throws(() => assertLosslessJson({ fromRole: undefined }), /fromRole: undefined/);
assert.throws(() => assertLosslessJson([1, undefined]), /\$\[1\]: undefined/);
assert.throws(() => assertLosslessJson({ n: Number.NaN }), /non-finite/);
assert.throws(() => assertLosslessJson({ n: Number.POSITIVE_INFINITY }), /non-finite/);
assert.throws(() => assertLosslessJson({ b: 1n }), /bigint/);
assert.throws(() => assertLosslessJson({ d: new Date() }), /non-plain object/);
{
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => assertLosslessJson(cyclic), /circular reference/);
  assert.throws(() => sanitizeLosslessJson(cyclic), /Circular reference/);
}
{
  const sanitized = sanitizeLosslessJson({ ok: true, fromRole: undefined, nested: [{ a: 1, b: undefined }] });
  assert.deepEqual(sanitized, { ok: true, nested: [{ a: 1 }] });
  assert.equal('fromRole' in sanitized, false);
  assert.equal('b' in sanitized.nested[0]!, false);
  assert.throws(() => sanitizeLosslessJson([1, undefined]), /Cannot sanitize undefined/);
  assert.throws(() => sanitizeLosslessJson({ n: Number.NaN }), /non-finite number/);
}

// 2. End-to-end IC-model lossless-JSON regression (unsanitized guidedTools + infoContracts).
const wasmPath = fileURLToPath(new URL('../../../../../lab-ontology/dist/ontology_ic.wasm', import.meta.url));
if (existsSync(wasmPath)) {
  const bridge = await openModel(wasmPath, 'Sqlite');
  const root = mkdtempSync(join(tmpdir(), 'dari-lossless-'));
  const model = join(root, 'ontology_ic.wasm');
  copyFileSync(wasmPath, model);
  const knowledge = createKnowledge({
    ctx: { cwd: root, workingDirectory: root, get: () => undefined } as any,
    log: () => {},
    config: { model, domain: 'ic' },
  });
  try {
    const datasets = Object.values(bridge.model.datasets);
    const relations = Object.values(bridge.model.relations ?? {});
    const typeKeys = Object.keys(bridge.model.types ?? {});
    const points = [
      ...datasets.map((d) => ({ id: 'datasets/' + d.id, kind: 'Dataset', dataset: d.id })),
      ...relations.map((r) => ({ id: 'relations/' + r.id, kind: 'Relation', relation: r.id })),
      ...typeKeys.map((symbol) => ({ id: 'sym:' + symbol, kind: 'Symbol', symbol })),
      ...datasets.slice(0, 15).flatMap((d) => {
        const members = Object.values(d.members);
        const dim = members.find((m) => m.kind === 'dimension');
        const meas = members.find((m) => m.kind === 'measure');
        return [
          ...(dim ? [{ id: `dim:${d.id}:${dim.id}`, kind: 'Dimension', dataset: d.id, dimension: dim.id }] : []),
          ...(meas ? [{ id: `meas:${d.id}:${meas.id}`, kind: 'Measure', dataset: d.id, measure: meas.id }] : []),
        ];
      }),
    ];
    const allContracts = infoContracts(bridge.model, points);
    assertLosslessJson(allContracts, 'full IC infoContracts');

    const tools = guidedTools([], knowledge, createManuals(), async (pts) => infoContracts(bridge.model, pts));
    const exec = { callId: 'lossless-test', agent: { session: { id: 'lossless', cwd: root } } } as any;
    const call = async (name: string, args: unknown) => {
      const tool = tools.find((t) => t.name === name)!;
      const out = await tool.execute(args as never, exec);
      assertLosslessJson(out, `${name}(${JSON.stringify(args)})`);
      return out as { ok?: boolean; [k: string]: unknown };
    };

    const defaultsId = 'help::ic::DOMAIN_DEFAULTS';
    const readDefaults = async () => {
      const result = await call('dari_kg_info', {ids: [defaultsId]});
      return (result.data as {manuals: {body: string}[]}).manuals[0]?.body;
    };
    assert.equal(await readDefaults(), undefined);
    const override = join(root, 'ontology_ic', 'domain-defaults.md');
    mkdirSync(join(root, 'ontology_ic'));
    const packaged = readFileSync(new URL('../../../../../lab-ontology/dist/ontology_ic/domain-defaults.md', import.meta.url), 'utf8').trim();
    for (const text of [packaged, '修订后的口径']) {
      writeFileSync(override, text);
      assert.equal(await readDefaults(), text);
    }
    rmSync(override);
    assert.equal(await readDefaults(), undefined);

    for (const ids of [
      ['ic::NETWORK_INTERFACE_KPI', 'ic::NETWORK_PORT', 'ic::NETWORK_DEVICE'],
      ['ic::NETWORK_DEVICE'],
      ['help::ic::DATASETS'],
      ['help::ic::RELATIONS'],
      ['help::ic::TYPES'],
    ]) {
      const out = await call('dari_kg_info', { ids });
      assert.equal(out.ok, true);
      if (ids[0] === 'help::ic::DATASETS') {
        const body = ((out as any).data.manuals[0]?.body ?? '') as string;
        assert.match(body, /### UnionSet 与 Trait/);
        assert.match(body, /### Dataset、Subset 与 Extension/);
        assert.match(body, /digraph ic \{/);
        assert.match(body, /taillabel=/);
        assert.match(body, /headlabel=/);
        assert.doesNotMatch(body, /::SOURCE|::ALL\b/);
        assert.doesNotMatch(body, /PHYSICAL_PORT -> NETWORK_DEVICE/);
      }
    }

    for (const queries of [
      [{ entity: 'NetworkDevice' }],
      [{ entity: 'NetworkInterfaceKpi' }],
    ]) {
      const out = await call('dari_kg_discover', { queries });
      assert.equal(out.ok, true);
    }

    const routesOut = await call('dari_kg_routes', {
      from: 'ic::NETWORK_INTERFACE_KPI',
      to: 'ic::NETWORK_DEVICE',
    });
    assert.equal(routesOut.ok, true);

    console.log('Lossless JSON unit + full IC model regression passed');
  } finally {
    knowledge.dispose();
    await bridge.close();
    rmSync(root, { recursive: true, force: true });
  }
}
