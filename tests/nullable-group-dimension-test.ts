import assert from 'node:assert/strict';
import {analyze, optional} from '../packages/dari-core/src/compiler.ts';
import type {IntentType} from '../packages/dari-core/src/model.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';

const {model} = createFixtureModel();
const dataset = model.datasets['demo::DeviceKpi'];
const tenant = dataset.members.tenant_id;
let translated: IntentType | undefined;
const groupedModel = {
    ...model,
    datasets: {...model.datasets, [dataset.symbol]: {
        ...dataset,
        dimensions: [{name: 'tenant', keys: ['tenant_id'], nullable_keys: ['tenant_id']}],
        members: {...dataset.members, tenant_id: {
            ...tenant,
            type: optional(tenant.type),
            capabilities: {projectable: true, groupable: true, filters: [], orderable: true}
        }}
    }},
    check_type(intent: IntentType): never {
        translated = intent;
        throw new Error('test stops after translating the plan');
    }
};

for (const policy of ['deny_none', 'allow_none']) {
    for (const key of [
        `${policy}(a.tenant_id)`,
        `${policy}({tenant_id: a.tenant_id})`,
        `{tenant_id: ${policy}(a.tenant_id)}`
    ]) {
        translated = undefined;
        const result = analyze(`data result = query_remote! {
            let a = from(demo::DeviceKpi);
            let g = a |> group_by(${key});
            g |> project({tenant_id: g.tenant_id, total: count()})
        }; answer tree! {Answer []};`, groupedModel);
        const intent = translated as IntentType | undefined;
        assert(intent, `${key}: ${JSON.stringify(result.diagnostics)}`);
        assert.equal(intent.source.kind, 'regroup');
        if (intent.source.kind !== 'regroup') throw new Error('expected regroup');
        const projection = intent.source.inputs[0].steps[0];
        assert(projection.kind === 'project' && projection.value.kind === 'record');
        const input = Object.values(projection.value.fields)[0];
        if (policy === 'deny_none') {
            assert(input.kind === 'call' && input.name === 'deny_none');
            assert.equal(input.args[0].kind, 'member');
        } else {
            assert.equal(input.kind, 'member');
        }
    }
}
