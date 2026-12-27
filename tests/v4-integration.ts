import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {generateSql} from '../packages/dari/src/generate-sql.ts';
import {openModel, replayModel} from './legacy-model.ts';
import {fetchWasmGcKnowledge} from '../packages/dari-model/src/telora-model.ts';
import {discoverConcepts} from '../packages/dari-model/src/concept-knowledge.ts';
import {readUnionSets} from '../packages/dari-model/src/abstract-dataset-unions.ts';
import {readPoints} from '../packages/dari-model/src/point-knowledge.ts';
import {infoContracts} from '../packages/dari-model/src/dari-info-contract.ts';
import {routesByDatasetSymbol} from '../packages/dari-model/src/dataset-routes.ts';
import {collectProgrammedKnowledge} from '../packages/dari-model/src/programmed-knowledge.ts';
import {derivePublishedKnowledge} from '../packages/dari-model/src/published-knowledge.ts';
import {analyze, check, ModelCheckFailure, type InputOrigin} from '@local/dari-core';
const draft = `data second = query! {
    from(ic::NETWORK_DEVICE as b) |> filter(b.name != "Beta") |> project({peer:b.id})
};
data third = query! {
    from(ic::NETWORK_DEVICE as c) |> filter(c.name != "Gamma") |> project({other:c.id})
};
data rows = query! {
    from(ic::NETWORK_DEVICE as a)
    |> filter(a.name == "Alpha") |> project({id:a.id, label:a.name})
    |> filter(exists(second))
    |> filter(!exists(third))
    |> order_by(asc($.id)) |> top(1)
}; answer tree! {Answer [Table(data=rows)]};`;

const artifact = process.argv[2];
if (!artifact) throw Error('Pass the IC model path');
for (const dialect of ['Sqlite', 'Postgres', 'Uql'] as const) {
    const bridge = await openModel(artifact, dialect);
    try {
        type Batch=NonNullable<typeof bridge.model.compileProgram>;
        function inspect(visit:(response:any,intent:any,origins:InputOrigin[])=>void):Batch{
            return (...args)=>{
                bridge.startProofs();
                try {
                    const batch=bridge.model.compileProgram!(...args);
                    const [[key,reply]]=bridge.proofs().resolutions;
                    assert.equal(JSON.parse(key)[0],'compile_program');
                    for(const {name,result} of (reply as any).queries){
                        const proof=batch.get(name);
                        if(typeof proof==='function'&&result)batch.set(name,(...input)=>{
                            const response=proof(...input);
                            visit(response,result.intent,args[1]);
                            return response;
                        });
                    }
                    return batch;
                } finally {bridge.resetProofs();}
            };
        }
        bridge.startProofs();
        let encoded: {json:string;origins:InputOrigin[]};
        let plan: unknown;
        check(draft, {...bridge.model, compileProgram:inspect((result,intent,origins)=>{
            encoded = {json:JSON.stringify(intent),origins};
            plan = result.shape.plan;
        })});
        bridge.resetProofs();
        const wire = JSON.parse(encoded.json);
        const [nested, scan] = wire.source.inputs;
        assert.equal(wire.source.kind, 'identity_join');
        assert.equal(nested.source.kind, 'identity_join');
        assert.deepEqual([...nested.source.inputs, scan].map(node => node.source.kind), ['scan', 'scan', 'scan']);
        const path = ['input', 'queries', 0, 'ast', 'steps', 0, 'args', 0, 'left'];
        const origin = encoded.origins.find(o => !o.key && JSON.stringify(o.path) === JSON.stringify(path));
        assert.ok(origin);
        assert.equal(draft.slice(origin.span.start, origin.span.end), 'b.name');
        for (const total of [false, true]) {
            const statement = bridge.bind(plan, [], total);
            assert.deepEqual(statement.bindings, ['Alpha', 'Beta', 'Gamma']);
            assert.deepEqual(statement.sql.match(/\$\d+|\?/g), dialect === 'Postgres' ? ['$1', '$2', '$3'] : ['?', '?', '?']);
            assert.equal(statement.sql.includes('COUNT(*)'), total);
            const declarations = [...statement.sql.matchAll(/(__rel_\w+) AS (?:MATERIALIZED )?\(/g)].map(match => match[1]);
            assert.ok(declarations.length >= 4);
            assert.equal(new Set(declarations).size, declarations.length);
            const references = [...statement.sql.matchAll(/(?:FROM|JOIN) (__rel_\w+)/g)].map(match => match[1]);
            assert.deepEqual(new Set(references), new Set(declarations));
        }

        const query = (body: string, decls = '') => `${decls}\ndata rows=query! {${body}}; answer tree! {Answer [Table(data=rows)]};`;
        {
            const terminal={id:'result',kind:'into_opt',body:{}};
            const transform=(steps:any[],base=wire)=>bridge.checkWire(JSON.stringify({...base,steps}));
            const plain=transform(wire.steps);
            const optional=transform([...wire.steps,terminal]);
            assert.equal(optional.result_kind,'into_opt');
            assert.equal(optional.sql,plain.sql);
            assert.notEqual(optional.receipt.inputDigest,plain.receipt.inputDigest);
            assert.deepEqual(optional.receipt.consumedStepIds,[...plain.receipt.consumedStepIds,'result']);
            assert.throws(()=>transform([...wire.steps,{...terminal,kind:'into_one'}]),/exact bound/);
            assert.throws(()=>transform([...wire.steps,{...terminal,body:{limit:1}}]),/no arguments/);
            assert.throws(()=>transform([...wire.steps,{...terminal,id:wire.steps[0].id}]),/unique/);
            assert.throws(()=>transform([...wire.steps.slice(0,-1),terminal,wire.steps.at(-1)]),/outermost/);
            const child=structuredClone(wire);
            child.source.inputs[1].steps.push(terminal);
            assert.throws(()=>transform(child.steps,child),/outermost/);
            const from='from(ic::NETWORK_DEVICE as d)';
            const top=from+' |> project({id:d.id}) |> order_by(asc($.id)) |> top(1)';
            const aggregate=from+' |> group_by({}) |> project({n:count()})';
            const program=(body:string,extra='')=>`data rows=query! {${body}}; ${extra} answer tree! {Answer []};`;
            for(const body of [top+' |> into_opt()',aggregate+' |> into_one()',aggregate+' |> into_opt()',from+' |> count()'])check(program(body),bridge.model);
            check(program(aggregate,'data row=rows |> into_one();'),bridge.model);
            check(program(top,'data row=into_opt(rows);'),bridge.model);
            check(program(top,'data alias=rows;data row=into_opt(alias);'),bridge.model);
            for(const [src,code] of [
                [program(top+' |> into_one()'),'exact-row-bound'],
                [program(top,'data row=rows |> into_one();'),'exact-row-bound'],
                [program(aggregate+' |> filter($.n > 0) |> into_one()'),'exact-row-bound'],
                [program(top.replace('top(1)','top(2)')+' |> into_opt()'),'optional-row-bound'],
            ]){
                const [error]=analyze(src,bridge.model).diagnostics;
                assert.equal(error?.code,code,JSON.stringify(error));
                assert.equal(error.stage,'model');
                assert.match(error.expression??'',/into_(one|opt)/);
            }
            bridge.startProofs();
            check(program(aggregate),bridge.model);
            const base=JSON.parse(JSON.stringify(bridge.proofs().resolutions.at(-1)?.[1])).queries[0].result.intent;
            assert.equal(transform([...base.steps,{...terminal,kind:'into_scalar'}],base).result_kind,'into_scalar');
            bridge.startProofs();
            const converted=program(top+' |> into_opt()');
            check(converted,bridge.model);
            for(const missing of ['receipt','kind']){
                const snapshot=JSON.parse(JSON.stringify(bridge.proofs()));
                const result=snapshot.resolutions.at(-1)[1].queries[0].result;
                for(const part of [result.type,result.plan]){
                    if(missing==='kind')delete part.result_kind;
                    else part.receipt.consumedStepIds.pop();
                }
                const altered=await replayModel(snapshot);
                try {assert.throws(()=>check(converted,altered.model),/complete intent|result conversion/);}
                finally {await altered.close();}
            }
            bridge.resetProofs();
        }
        const devices='data devices=query! {from_union!(ic::AbstractDevice + ic::IsManaged, ic::ALL_DEVICES as d) |> project({id:d.device_id})};';
        const dotNavigation=query(`from(ic::PON_OLT as o) |> connect(deny_none(o.tenant) as t)
            |> project({id:o.id}) |> order_by(asc($.id)) |> top(5)`);
        assert.match(analyze(dotNavigation,bridge.model).diagnostics[0].suggestion??'',/o->tenant/);
        const groupedNode=query(`from(ic::PON_OLT as o) |> group_by({device:o})
            |> project({key:o,n:count()}) |> order_by(desc($.n)) |> top(5)`);
        assert.match(analyze(groupedNode,bridge.model).diagnostics[0].suggestion??'',/o\.id/);
        const nullableAttribute=query(`from_union!(ic::AbstractDevice + ic::IsManaged, ic::ALL_DEVICES as d)
            |> group_by(allow_none(d.manufacturer)) |> project({brand:$.manufacturer,n:count()})
            |> order_by(desc($.n),asc($.brand)) |> top(5)`);
        check(nullableAttribute,bridge.model);
        const resolvedLabel=query(`from(ic::TERMINAL_DEVICE as t)
            |> group_by(deny_none({domain:t.access_resource_domain,device:t.access_target_id}))
            |> project({device:$.device,domain:$.domain,n:count()})
            |> order_by(desc($.n),asc($.device)) |> top(5)
            |> lookup_identity($.device,$.domain,"label")`);
        check(resolvedLabel,bridge.model);
        const crossDomain=query(`from(ic::NETWORK_DEVICE as n) |> filter(exists(n.id, devices.id)) |> project({id:n.id}) |> order_by(asc($.id)) |> top(5)`,devices);
        check(crossDomain,bridge.model);
        const latest=`from(ic::DEVICE_MEMORY_SAMPLES as s)
            |> top_per({device:s.device_id},desc(s.ts),1)`;
        const selectMemory='|> project({id:s.device_id,usage:s.memory_usage})';
        const pageMemory='|> order_by(asc($.id)) |> top(5)';
        const memory=query(`${latest} |> filter(s.memory_usage > Percent(80))
            |> filter(exists(s.device_id, devices.id)) ${selectMemory} ${pageMemory}`,devices);
        const projectedMemory=query(`${latest} ${selectMemory}
            |> filter($.usage > Percent(80)) |> filter(exists($.id, devices.id)) ${pageMemory}`,devices);
        const derivedRelation=query(`samples |> connect(deny_none($->fans) as f)
            |> project({name:f.component_name}) |> order_by(asc($.name)) |> top(5)`,
            `${devices} data samples=query! {${latest} ${selectMemory} |> filter(exists($.id, devices.id))};`);
        assert.equal(analyze(derivedRelation,bridge.model).diagnostics[0].code,'union-relation-trait');
        check(derivedRelation.replace(' + ic::IsManaged',' + ic::IsManaged + ic::WithFan'),bridge.model);
        const invalid=`data rows=query! {${latest} |> filter(s.memory_usage > 80) ${selectMemory}};
            data first=query! {rows |> count()}; data second=query! {rows |> count()}; answer tree! {Answer []};`;
        const errors=analyze(invalid,bridge.model).diagnostics.filter(d=>d.severity!=='warning');
        assert.equal(errors.length,1,JSON.stringify(errors));
        assert.match(errors[0].suggestion??'',/右侧.*Percent/);
        assert.equal(errors[0].at,invalid.indexOf('s.memory_usage'));
        assert.equal(errors[0].asset,'rows');
        const reversed=analyze(invalid.replace('s.memory_usage > 80','80 < s.memory_usage'),bridge.model);
        assert.match(reversed.diagnostics[0].suggestion??'',/左侧.*Percent/);

        const explicit = 'from_union!(ic::AbstractDevice,[ic::NETWORK_DEVICE,ic::SERVER_DEVICE] as d)';
        const grouped = (source:string, key:string, member:string) => query(`${source}
            |> group_by(${key}) |> project({name:${member},n:count()}) |> order_by(desc($.n)) |> top(5)`);
        const siteName = grouped('from(ic::NETWORK_DEVICE as d) |> connect(deny_none(d->site) as site)', 'd', 'site.site_name');
        const deviceName = grouped(explicit, 'd', 'd.name');
        const nullableSlot = grouped('from(ic::NETWORK_DEVICE as d) |> connect(allow_none(d->slots) as slot)', 'allow_none(slot)', 'd.name');
        const matchedSlot = nullableSlot.replace('group_by(allow_none(slot))','group_by(deny_none(slot))');
        const namedDevice = grouped('from(ic::NETWORK_DEVICE as d)', '{device:d}', '$.device.name');
        for (const source of [siteName, matchedSlot, deviceName, namedDevice]) {
            check(source, {...bridge.model, compileProgram:inspect((response,intent)=>{
                const request = intent;
                const [group, project] = request.steps;
                assert.equal(group.kind, 'group_by');
                assert.equal(group.body.fields.length, 1);
                const key = group.body.fields[0].value;
                assert.equal(key.kind, source === matchedSlot ? 'output' : 'identity_column');
                const inputs = request.source.inputs[0].steps.at(-1).body.fields;
                assert.equal(inputs.length, 2);
                const identity = inputs.find((f:{name:string})=>f.name === key.name);
                const member = source === matchedSlot ? identity.value.args[0] : identity.value;
                assert.equal(member.kind, 'member');
                assert.equal(member.node, source === matchedSlot ? 'node_1' : 'node_0');
                assert.equal(project.body.fields[0].value.name, 'group_input_0');
                const result=response.shape;
                const {sql} = bridge.bind(result.plan, []);
                assert.match(sql, /GROUP BY [^)]*identity_input_1[^)]*group_input_0/);
                if (source === matchedSlot) {
                    assert.match(sql, /IS NOT NULL/i);
                    if (dialect === 'Sqlite') {
                        const db = new DatabaseSync(':memory:');
                        try {
                            db.exec(`CREATE TABLE EntNetworkElementView(id INTEGER PRIMARY KEY, name TEXT);
                                CREATE TABLE EnterpriseSlot(id INTEGER PRIMARY KEY, refParentNE INTEGER);
                                INSERT INTO EntNetworkElementView VALUES (1,'A'),(2,'B'),(3,'C');
                                INSERT INTO EnterpriseSlot VALUES (11,1),(12,1);`);
                            assert.deepEqual(db.prepare(sql).all().map(row => [row.name,row.n]), [['A',1],['A',1]]);
                        } finally { db.close(); }
                    }
                    assert.equal(identity.value.name, 'deny_none');
                    identity.value = member;
                    assert.throws(() => bridge.checkWire(JSON.stringify(request)), /Grouped projection requires/);
                }
                })});
        }
        assert.throws(() => check(nullableSlot,bridge.model), (error: Error) => {
            assert.match(error.message, /Grouped projection requires/);
            assert.match(error.message, /d\.name/);
            assert.doesNotMatch(error.message, /identity_input_|group_input_/);
            return true;
        });
        check(grouped('from(ic::NETWORK_DEVICE as d)', 'd', 'd.id'), bridge.model);
        check(query('from(ic::NETWORK_DEVICE as d) |> group_by(d) |> project({n:count()}) |> order_by(desc($.n)) |> top(5)'), bridge.model);
        const names = query(`${explicit} |> project({n:d.name}) |> order_by(asc($.n)) |> fit_to_view()`);
        assert.throws(() => check(names.replace('ic::SERVER_DEVICE','ic::NETWORK_DEVICE'),bridge.model), /at most once/);
        const emptyScope = names.replace('ic::AbstractDevice','ic::AbstractDevice + ic::IsManaged + ic::WithFan')
            .replace('ic::NETWORK_DEVICE,ic::SERVER_DEVICE','ic::COLLABORATION_DEVICE');
        assert.throws(() => check(emptyScope,bridge.model), /No member.*implements required traits/);
        for (const use of ['filter(exists(d->fans as f, True)) |> project({n:d.name})', 'project({n:count(d.fans)})']) {
            const source = query(`${explicit} |> ${use} |> order_by(asc($.n)) |> fit_to_view()`);
            assert.throws(() => check(source, bridge.model), /trait|relation/i);
            check(source.replace('ic::AbstractDevice', 'ic::AbstractDevice + ic::WithFan'), bridge.model);
        }
        const fanDevices = `from_union!(ic::AbstractDevice + ic::IsManaged + ic::WithFan, ic::ALL_DEVICES as d)`;
        const fanAlarm = query(`${fanDevices}
            |> filter(exists(d->fans as f, True))
            |> filter(exists(d->main_alarms as a, a.cleared == ic::AlarmCleared::Uncleared
                && (a.severity == ic::AlarmSeverity::Major || a.severity == ic::AlarmSeverity::Critical)))
            |> project({ip:d.ip_address}) |> distinct() |> order_by(asc($.ip)) |> fit_to_view()`);
        check(fanAlarm, {...bridge.model, compileProgram:inspect((response,intent)=>{
            const result=response.shape;
            const {sql} = bridge.bind(result.plan, []);
            assert.equal(sql.match(/\bEXISTS\b/g)?.length, 6);
            assert.equal(sql.match(/T_CURRENT_ALARM/g)?.length, 3);
            assert.doesNotMatch(sql, /EntPonElement|EntCollaborationElement|COUNT\(/);
            if (dialect === 'Uql') assert.equal(sql.match(/AND 1 = 1/g)?.length, 3);
            })});
        if (dialect === 'Uql') {
            check(fanAlarm.replace('as f, True', 'as f, False'), {...bridge.model, compileProgram:inspect((response,intent)=>{
                const result=response.shape;
                const {sql} = bridge.bind(result.plan, []);
                assert.equal(sql.match(/AND 1 = 0/g)?.length, 3);
                })});
        }
        check(query(`${fanDevices} |> connect(deny_none(d->fans) as f)
            |> filter(contains(f.component_name,"Fan"))
            |> project({fan:f.component_name}) |> order_by(asc($.fan)) |> top(5)`), bridge.model);
        assert.throws(() => check(fanAlarm.replace(' + ic::WithFan', ''), bridge.model), /WithFan/);
        const idsDecl = `data ids = query! {
            from(ic::NETWORK_DEVICE_KPI as k) |> project({id:k.res_id}) |> distinct()
        };`;
        const observations = query(`
            from(ic::NETWORK_DEVICE_KPI as k)
            |> filter(exists(ids))
            |> group_by({device:k,hour:time_bucket(k.ts,BucketUnit::Hour)})
            |> project({id:k.res_id,hour:$.hour,cpu:avg(k.cpu_usage)})
            |> filter(exists(ids)) |> order_by(asc($.id)) |> top(5)
        `, idsDecl);
        for (const condition of ['exists(ids)', '!exists(ids)', 'exists(ids) || is_some(k.cpu_usage)']) {
            check(observations.replace('filter(exists(ids))',`filter(${condition})`),bridge.model);
        }
        assert.throws(() => check(observations.replace('cpu:avg(k.cpu_usage)','cpu:avg(k.cpu_usage),bad:k.cpu_usage'),bridge.model), /does not determine|grouped|group/i);
        const devicesDecl = `data devices = query! {
            from_union!(ic::AbstractDevice,ic::ALL_DEVICES as dev)
            |> filter(deny_none(dev.manufacturer == ic::Manufacturer::Huawei))
        };`;
        const composite = query(`
            from(ic::CURRENT_ALARM as a)
            |> filter(exists(a->main_device, devices))
            |> group_by({device:deny_none({kind:a.main_resource_domain,id:a.main_device_id})})
            |> project({id:$.id,kind:$.kind,n:count()})
            |> order_by(desc($.n)) |> top(5)
        `, devicesDecl);
        check(composite,bridge.model);
        const rematched = composite.replace('|> order_by','|> filter(exists(devices)) |> order_by');
        check(rematched,bridge.model);
        const repeated = composite.replace('device:deny_none', 'other:deny_none({kind:a.main_resource_domain,id:a.main_device_id}),device:deny_none');
        assert.throws(() => check(repeated.replace('id:$.id','id:$.id'),bridge.model), /Ambiguous dimension member/);
        check(composite.replace('device:deny_none','device:allow_none'),bridge.model);
        assert.throws(() => check(composite.replace('id:$.id','id:$.other'),bridge.model));
        assert.throws(() => check(composite.replace('kind:a.main_resource_domain,id:a.main_device_id','kind:a.main_resource_domain,csn:a.alarm_sequence_number'),bridge.model), /published composite dimension/);
        for (const policy of ['allow_none','deny_none']) {
            const publicJoin = query(`
                from(ic::CURRENT_ALARM as a)
                |> connect(${policy}(a->main_device), devices as dev)
                |> project({device:dev.device_id,csn:a.alarm_sequence_number})
                |> order_by(asc($.csn)) |> top(3)
            `, devicesDecl);
            check(publicJoin,bridge.model);
        }
        const xyzDecls = `
            data x = query! { from_union!(ic::AbstractDevice,[ic::NETWORK_DEVICE,ic::SERVER_DEVICE]) };
            data y = query! { from_union!(ic::AbstractDevice,[ic::NETWORK_DEVICE,ic::SERVER_DEVICE]) };
            data z = query! { from_union!(ic::AbstractDevice,[ic::NETWORK_DEVICE,ic::SERVER_DEVICE]) };`;
        const bridgeJoin=query(`
            from(ic::CURRENT_ALARM as a)
            |> connect(deny_none(a->main_device), x as rx)
            |> connect(deny_none(a->main_device), y as ry)
            |> connect(deny_none(a->main_device), z as rz)
            |> project({x:rx.device_id,y:ry.device_id,z:rz.device_id})
            |> order_by(asc($.x)) |> top(3)
        `, xyzDecls);
        check(bridgeJoin,{...bridge.model,compileProgram:inspect((response,intent)=>{
            assert.equal(intent.source.kind,'scan');
            assert.equal(intent.source.nodes.filter((n:{union?:unknown})=>n.union).length,3);
            const result=response.shape;
            const sql = bridge.bind(result.plan,[]).sql;
            assert.ok(sql.includes('UNION ALL'));
            assert.ok(sql.includes('JOIN'));
            })});
        const avgRxDecl = `data avg_rx = query! {
            from(ic::PON_ONU_KPI as k)
            |> group_by(k)
            |> project({key:k.res_id,power:avg(k.receive_optical_power)})
        };`;
        const related = query(`
            from(ic::PON_ONU as onu)
            |> filter(exists(onu->kpis, avg_rx))
            |> connect(deny_none(onu->kpis), avg_rx as rx)
            |> project({name:onu.name,power:rx.power})
            |> order_by(asc($.name)) |> top(5)
        `, avgRxDecl);
        check(related,bridge.model);
        assert.throws(() => check(related.replace('key:k.res_id,',''),bridge.model), /complete endpoint|identity|端点完整身份/i);

        // A second edge can branch from the root after the cursor has
        // moved to another role. Both the alias and the next edge use it.
        const slotBranch = `
            from(ic::NETWORK_DEVICE as d)
            |> connect(deny_none(d->site) as site)
            |> filter(is_some(site.site_name))
            |> connect(deny_none(d->slots) as slot)`;
        const branch = query(`${slotBranch}
            |> connect(deny_none(slot->board_kpis) as sample)
            |> project({id:slot.id,cpu:sample.cpu_usage})
            |> order_by(asc($.id)) |> top(3)
        `);
        check(branch,bridge.model);
        check(query(`
            from(ic::SITE as s)
            |> connect(deny_none(s->network_devices) as d)
            |> filter(is_some(s.site_name))
            |> connect(deny_none(d->slots) as slot)
            |> connect(deny_none(slot->board_kpis) as sample)
            |> project({id:slot.id,cpu:sample.cpu_usage})
            |> order_by(asc($.id)) |> top(3)
        `),bridge.model);

        function statementFor(source:string,parameters:unknown[]=[]) {
            let checked:unknown;
            check(source,{...bridge.model,compileProgram:inspect((response,intent)=>{
                const result=response.shape;
                checked=result.plan;
                })});
            return bridge.bind(checked,parameters);
        }
        const alarmModels = query(`
            from(ic::CURRENT_ALARM as a)
            |> filter(deny_none(a.classified_resource_type == ic::AlarmResourceClass::ServerBlade))
            |> project({model:a.reported_product_name})
            |> order_by(asc($.model)) |> top(5)`);
        const modelSql = statementFor(alarmModels).sql;
        assert.match(modelSql, /METYPE/);
        assert.match(modelSql, /PRODUCTNAME/);
        assert.throws(() => check(alarmModels.replace('AlarmResourceClass','ResourceClass'),bridge.model),
            /AlarmResourceClass/);
        const originalTypes = statementFor(query(`
            from(ic::CURRENT_ALARM as a)
            |> filter(deny_none(a.original_source_system_type == "eSight_Server"))
            |> group_by({resource:a.original_resource_type,source:a.original_source_system_type})
            |> project({resource:$.resource,source:$.source,n:count()})
            |> order_by(desc($.n)) |> top(5)`));
        const classifiedTypes = statementFor(query(`
            from(ic::CURRENT_ALARM as a)
            |> filter(deny_none(a.classified_source_system_type == ic::AlarmOriginSystemKind::Unknown))
            |> filter(deny_none(a.classified_resource_type == ic::AlarmResourceClass::Unknown))
            |> group_by({}) |> project({n:count()})`));
        const alarmNumbers = statementFor(query(`
            from(ic::CURRENT_ALARM as a)
            |> project({alarm:a.alarm_sequence_number,source:a.source_alarm_sequence_number})
            |> order_by(asc($.alarm)) |> top(2)`));
        if (dialect === 'Sqlite') {
            const db = new DatabaseSync(':memory:');
            try {
                db.exec(`CREATE TABLE T_CURRENT_ALARM(CSN INTEGER, SUBCSN INTEGER);
                    INSERT INTO T_CURRENT_ALARM VALUES (1,42), (2,NULL);`);
                const rows = db.prepare(alarmNumbers.sql).all(...alarmNumbers.bindings);
                assert.deepEqual(rows.map(row => [row.alarm,row.source]), [[1,42],[2,null]]);
                db.exec(`ALTER TABLE T_CURRENT_ALARM ADD METYPE TEXT;
                    ALTER TABLE T_CURRENT_ALARM ADD ORIGINSYSTEMTYPE TEXT;
                    INSERT INTO T_CURRENT_ALARM (METYPE,ORIGINSYSTEMTYPE) VALUES
                        ('NE10TE','eSight_Server'), ('NE10TE','eSight_Server'),
                        ('EntPhysicalServer','eSight_Server'), ('EntNetworkElement','eSight_Storage'),
                        ('Switch','NMS');`);
                const groups = db.prepare(originalTypes.sql).all(...originalTypes.bindings);
                assert.deepEqual(groups.map(row => [row.resource,row.source,row.n]), [
                    ['NE10TE','eSight_Server',2], ['EntPhysicalServer','eSight_Server',1],
                ]);
                assert.equal(db.prepare(classifiedTypes.sql).get(...classifiedTypes.bindings)?.n,4);
            } finally {
                db.close();
            }
        }
        const chassis = `from_union!(ic::Chassis, ic::CHASSIS as c)
            |> filter(deny_none(c.unified_running_status == ic::ChassisRunningStatus::Normal))`;
        const frames = statementFor(query(`${chassis}
            |> project({name:c.name,device:c.device_name,site:c.site_name,tenant:c.tenant_id,status:c.unified_running_status})
            |> order_by(asc($.name)) |> top(10)`));
        assert.match(frames.sql, /EnterpriseFrame/);
        assert.match(frames.sql, /SYS_Chassis/);
        assert.match(frames.sql, /UNION ALL/);
        if (dialect === 'Sqlite') {
            const db = new DatabaseSync(':memory:');
            try {
                db.exec(`
                    CREATE VIEW V_SITE AS SELECT 1 SITE_ID, 'HQ' NAME;
                    CREATE VIEW EntNetworkElementView AS SELECT 2 id, 'Router' name, NULL ipAddress, 1 projectId, NULL refParentSubnet;
                    CREATE VIEW HuaweiStorageDevice AS SELECT 3 id, 'Array' name, NULL ipAddress, NULL projectId, 1 parentResId;
                    CREATE TABLE EnterpriseFrame(frameDn TEXT PRIMARY KEY, name, tenantId, unifiedRunningStatus, refParentNE);
                    CREATE TABLE SYS_Chassis(id TEXT PRIMARY KEY, name, tenantId, unifiedRunningStatus, parentResId);
                    INSERT INTO EnterpriseFrame VALUES ('1','A','T',1,2), ('2','B','T',1,NULL), ('3','C','T',5,2);
                    INSERT INTO SYS_Chassis VALUES ('1','D','T',1,3), ('2','E','T',1,99), ('3','F','T',NULL,3);
                `);
                const rows = db.prepare(frames.sql).all(...frames.bindings);
                assert.deepEqual(rows.map(r => [r.name,r.device,r.site,r.tenant,r.status]), [
                    ['A','Router','HQ','T','Normal'], ['B',null,null,'T','Normal'],
                    ['D','Array','HQ','T','Normal'], ['E',null,null,'T','Normal'],
                ]);
                for (const [filter, expected] of [['',4], ['|> filter(deny_none(c.site_name == "HQ"))',2]] as const) {
                    const tally = statementFor(query(`${chassis} ${filter} |> group_by({}) |> project({n:count()})`));
                    assert.equal(db.prepare(tally.sql).get(...tally.bindings)?.n, expected);
                }
            } finally {
                db.close();
            }
        }
        function equivalent(source:string,variant:string) {
            const expected=statementFor(source);
            const actual=statementFor(variant);
            assert.equal(actual.sql,expected.sql);
            assert.deepEqual(actual.bindings,expected.bindings);
        }
        const bySlot = query(`${slotBranch}
            |> group_by(slot)
            |> project({devices:count_distinct(d.id),slots:count_distinct(slot.id)})
            |> order_by(asc($.devices)) |> top(3)
        `);
        const renameRoot = (source:string) => source
            .replace('as d','as root')
            .replaceAll('d->','root->')
            .replaceAll('(d.','(root.');
        if (dialect==='Sqlite') {
            const db=new DatabaseSync(':memory:');
            try {
                db.exec(`
                    CREATE VIEW EntNetworkElementView AS SELECT 1 id, 1 projectId, NULL refParentSubnet;
                    CREATE VIEW V_SITE AS SELECT 1 SITE_ID, 'HQ' NAME;
                    CREATE VIEW EnterpriseSlot AS SELECT 10 id, 1 refParentNE UNION ALL SELECT 11, 1;
                `);
                for (const source of [bySlot,renameRoot(bySlot)]) {
                    const statement=statementFor(source);
                    const rows=db.prepare(statement.sql).all(...statement.bindings);
                    assert.deepEqual(rows.map(row=>[row.devices,row.slots]),[[1,1],[1,1]]);
                }
            } finally {
                db.close();
            }
        }
        equivalent(bySlot,renameRoot(bySlot));
        equivalent(branch,renameRoot(branch));
        const witness=query(`
            from(ic::NETWORK_DEVICE as d)
            |> filter(exists(d->slots))
            |> connect(deny_none(d->slots) as sl)
            |> project({id:sl.id})
            |> order_by(asc($.id)) |> top(3)
        `);
        const witnessAlias=query(`
            from(ic::NETWORK_DEVICE as d)
            |> filter(exists(d->slots as peer, True))
            |> connect(deny_none(d->slots) as sl)
            |> project({id:sl.id})
            |> order_by(asc($.id)) |> top(3)
        `);
        equivalent(witness,witnessAlias);
        const nestedWitness=witness.replace('exists(d->slots)','exists(d->slots as sl2, exists(sl2->board_kpis))');
        equivalent(nestedWitness,nestedWitness.replace('as sl2, exists(sl2->board_kpis)','as inner, exists(inner->board_kpis)'));
        assert.throws(()=>check(branch.replace('slot.id','other.id'),bridge.model),/unknown alias other/i);
        assert.throws(()=>check(query(`from(ic::NETWORK_DEVICE as d) |> pair(from(ic::NETWORK_DEVICE as d)) |> project({n:count()})`),bridge.model),
            /Duplicate alias d|independent bound model nodes/i);
        const paired=query(`
            from(ic::NETWORK_DEVICE_KPI as a)
            |> pair(from(ic::NETWORK_DEVICE_KPI as b))
            |> group_by({before:a,after:b})
            |> project({before:avg(a.cpu_usage),after:avg(b.cpu_usage)})
            |> order_by(desc($.before)) |> top(1)
        `);
        equivalent(paired,paired.replaceAll('as b','as other').replace('after:b','after:other').replace('b.cpu_usage','other.cpu_usage'));
        check(paired.replace('top(1)', 'top(1) |> count_distinct($.before)').replace('Table(data=rows)', 'UseValue(ref=rows)'),bridge.model);
        check(query(`from(ic::NETWORK_DEVICE_KPI as a)
            |> group_by({}) |> project({n:count()}) |> nth(1)`),bridge.model);

        const identityMatch=query(`from(ic::ALL_DEVICES as d)
            |> filter(exists(d.manufacturer, reference.brand))
            |> filter(!exists(d.device_id, reference.id))
            |> project({id:d.device_id}) |> order_by(asc($.id)) |> top(3)`,
            'data reference=query! {from(ic::ALL_DEVICES as r) |> filter(r.name == "Example") |> project({id:r.device_id,brand:r.manufacturer})};');
        check(identityMatch,bridge.model);
        {
            const rates=(projection:string)=>query(`from(ic::NETWORK_INTERFACE_KPI as k)
                ${projection} |> order_by(desc($.total)) |> top(10)`);
            const nested=statementFor(rates(`|> project({
                total:deny_none(k.inbound_byte_rate) + deny_none(k.outbound_byte_rate)})`));
            const staged=statementFor(rates(`
                |> project({rx:deny_none(k.inbound_byte_rate),tx:deny_none(k.outbound_byte_rate)})
                |> project({total:$.rx + $.tx})`));
            if (dialect==='Sqlite') {
                const db=new DatabaseSync(':memory:');
                try {
                    db.exec(`CREATE TABLE NetworkDeviceInterfaceKPI(ifHCInOctetsSpeed REAL,ifHCOutOctetsSpeed REAL);
                        INSERT INTO NetworkDeviceInterfaceKPI VALUES
                            (NULL,7),(8,NULL),(NULL,NULL),(0,0),(3,4),(5,2);`);
                    const totals=(stmt:typeof nested)=>db.prepare(stmt.sql).all(...stmt.bindings).map(row=>row.total);
                    const actual=totals(nested);
                    assert.deepEqual(actual,[7,7,0]);
                    assert.deepEqual(actual,totals(staged));
                } finally { db.close(); }
            }
            const conditional=rates(`|> project({total:case_when(is_some(k.inbound_byte_rate),
                deny_none(k.inbound_byte_rate),k.outbound_byte_rate)})`);
            assert.throws(()=>check(conditional,bridge.model),/conditional|分步投影/);
        }
        const invalidSite=query(`from(ic::PON_OLT as o) |> project({id:o.id})
            |> connect(allow_none($->site) as st) |> project({site:st.name}) |> order_by(asc($.site)) |> top(5)`);
        const siteError=analyze(invalidSite,bridge.model).diagnostics[0];
        assert.match(siteError.message,/Unknown model member st\.name/);
        assert.equal(siteError.at,invalidSite.indexOf('st.name'));
        assert.match(siteError.reason??'',/site_name/);
        const projectedFans = query(`${fanDevices} |> project({key:d.device_id})
            |> connect(allow_none($->fans) as f) |> project({dev:$.key,detail:f.component_name})
            |> order_by(asc($.dev),asc($.detail)) |> top(5)`);
        check(projectedFans,{...bridge.model,compileProgram:inspect((response,intent)=>{
            const wire = intent;
            assert.equal(wire.steps[0].body.relation,'ic::WithFan::fans');
            assert.equal(wire.steps[0].body.mode,'connect');
            assert.equal(wire.steps[0].body.policy,'allow_none');
            const overridden=structuredClone(wire);
            overridden.steps[0].body.keys=[{left:'key',right:'peer_0_component_name'}];
            assert.throws(()=>bridge.checkWire(JSON.stringify(overridden)),/cannot override inferred keys/);
            assert.deepEqual(wire.steps[0].body.keys,[]);
            const node = wire.source.inputs[0].source.nodes[0];
            node.union.traits = ['ic::IsManaged'];
            assert.throws(() => bridge.checkWire(JSON.stringify(wire)), /WithFan|published.*relation/);
            node.union.optional_traits = ['ic::UnknownTrait'];
            assert.throws(() => bridge.checkWire(JSON.stringify(wire)), /未发布能力/);
            })});
        assert.throws(()=>check(projectedFans.replace(' + ic::WithFan',''),bridge.model), /requires ic::WithFan/);
        const conflict=query(`from(ic::NETWORK_DEVICE as d) |> project({id:d.id,label:d.name})
            |> connect(deny_none(peer) as p) |> project({id:$.id}) |> order_by(asc($.id)) |> top(5)`,
            'data peer=query! {from(ic::NETWORK_DEVICE as d) |> project({id:d.id,label:d.name})};');
        assert.throws(()=>check(conflict,bridge.model),/outside shared identity keys: label/);
        const projectedExists = query(`${fanDevices} |> project({key:d.device_id})
            |> filter(exists($->fans)) |> project({dev:$.key}) |> order_by(asc($.dev)) |> top(5)`);
        check(projectedExists,bridge.model);
        assert.throws(()=>check(projectedExists.replace(' + ic::WithFan',''),bridge.model),/WithFan|published.*relation/);
        const assertModelRejects = (src:string, pattern:RegExp, expression:string) => {
            let submitted=false;
            assert.throws(()=>check(src,{...bridge.model,compileProgram(...args){
                submitted=true;
                return bridge.model.compileProgram!(...args);
            }}),(error:Error)=>{
                assert.match(error.message,pattern);
                assert.ok(error.message.includes('表达式：'+expression),error.message);
                return true;
            });
            assert.equal(submitted,true);
        };
        assertModelRejects(nullableSlot.replace('group_by(allow_none(slot))','group_by(slot)'),/Optional identity/,'slot');
        assertModelRejects(query('from(ic::NETWORK_DEVICE as d) |> project({dev:deny_none(d.id)}) |> order_by(asc($.dev)) |> top(5)'),/already nonnullable/,'deny_none(d.id)');
        assertModelRejects(query(`from(ic::NETWORK_DEVICE as d)
            |> group_by({cls:d.device_class}) |> project({cls:$.cls,n:count()})
            |> connect(deny_none($->site) as st) |> project({cls:$.cls,sid:st.id,n:$.n})
            |> order_by(asc($.cls)) |> top(5)`), /端点完整身份/,'connect(deny_none($->site) as st)');
        const directRank = query(`union_all!(ic::AbstractDevice,[from(ic::NETWORK_DEVICE as d)
            |> top_per(d,asc(d.id),1),from(ic::SERVER_DEVICE)])
            |> project({name:$.name}) |> order_by(asc($.name)) |> top(5)`);
        assert.match(statementFor(directRank).sql,/ROW_NUMBER/i);
        const navigationCases = [
            ['from(ic::NETWORK_DEVICE as d)','d','id','slots','id'],
            [fanDevices,'d','device_id','fans','component_name'],
            ['from(ic::CURRENT_ALARM as a)','a','alarm_sequence_number','main_device','device_id']
        ];
        const snapshot = dialect==='Sqlite' && process.env.IC_TEST_SQLITE
            ? new DatabaseSync(process.env.IC_TEST_SQLITE,{readOnly:true}) : undefined;
        try {
            const rankedMemory=statementFor(memory,[80]), projected=statementFor(projectedMemory,[80]);
            assert.match(rankedMemory.sql,/ROW_NUMBER/i);
            if(snapshot){
                const allRows=(stmt:typeof rankedMemory)=>{
                    assert.match(stmt.sql,/ LIMIT [56]$/);
                    return snapshot.prepare(stmt.sql.replace(/ LIMIT [56]$/,'')).all(...stmt.bindings);
                };
                for(const source of [nullableAttribute,resolvedLabel]){
                    const result=statementFor(source);
                    assert.ok(snapshot.prepare(result.sql).all(...result.bindings).length>0);
                }
                const networkOnly=crossDomain.replace(devices,'').replace(' |> filter(exists(n.id, devices.id))','');
                const networkRows=allRows(statementFor(networkOnly));
                assert.ok(networkRows.length>0);
                assert.deepEqual(allRows(statementFor(crossDomain)),networkRows);
                const excluded=crossDomain.replace(' |> project({id:d.device_id})',' |> filter(d.device_id != d.device_id) |> project({id:d.device_id})');
                assert.deepEqual(allRows(statementFor(excluded)),[]);
                const expected=allRows(projected);
                assert.ok(expected.length>0);
                assert.deepEqual(allRows(rankedMemory),expected);
            }
            for(const [source,alias,key,role,item] of navigationCases)for(const policy of ['deny_none','allow_none']){
                const build = (projected:boolean) => statementFor(query(`${source}
                    ${projected?`|> project({key:${alias}.${key}})`:''}
                    |> connect(${policy}(${projected?'$':alias}->${role}) as x)
                    |> project({dev:${projected?'$.key':alias+'.'+key},detail:x.${item}})
                    |> order_by(asc($.dev),asc($.detail)) |> top(5)`));
                const before=build(false), after=build(true);
                const ranked=statementFor(query(`${source} |> top_per(${alias},asc(${alias}.${key}),1)
                    |> connect(${policy}(${alias}->${role}) as x)
                    |> project({dev:${alias}.${key},detail:x.${item}})
                    |> order_by(asc($.dev),asc($.detail)) |> top(5)`));
                assert.match(ranked.sql,/ROW_NUMBER/i);
                if(role==='slots')assert.doesNotMatch(after.sql,/nativeId|tenantId|frameId|projectId/i);
                if(snapshot){
                    // Remove only the outer page bound to compare the entire ordered multiset.
                    const rows = (statement:typeof before) => {
                        assert.match(statement.sql,/ LIMIT [56]$/);
                        return snapshot.prepare(statement.sql.replace(/ LIMIT [56]$/,'')).all(...statement.bindings);
                    };
                    const expected=rows(before), actual=rows(after);
                    assert.deepEqual(actual,expected,`${role} ${policy}`);
                    assert.deepEqual(rows(ranked),expected,`${role} ${policy} after rank`);
                    console.log(`${role} ${policy} matched across direct, projected and ranked navigation`);
                }
            }
        } finally {snapshot?.close();}
        const alignSlot = (rank:string,policy:string) => query(`
            union_all!(ic::AbstractDevice,[
                from(ic::NETWORK_SLOT as s) ${rank} |> connect(${policy}(s->device) as d),
                from(ic::SERVER_DEVICE)
            ]) |> project({name:$.name}) |> order_by(asc($.name)) |> top(5)`);
        const slotRank = '|> top_per({slot:s.id},asc(s.id),1)';
        for (const rank of ['',slotRank]) {
            let submitted = false;
            const optional = alignSlot(rank,'allow_none');
            assert.throws(() => check(optional,{...bridge.model,compileProgram(...args) {
                submitted = true;
                return bridge.model.compileProgram!(...args);
            }}), /Union alignment requires a matched endpoint/);
            assert.equal(submitted,true);
            // Recover the accepted intent and forge optionality at the proof boundary.
            check(alignSlot(rank,'deny_none'),{...bridge.model,compileProgram:inspect((response,wire)=>{
                const branch = wire.source.inputs[0];
                const scan = rank ? branch.source.inputs[0] : branch;
                assert.deepEqual(scan.steps.map((s:{kind:string}) => s.kind),
                    [...(rank ? ['rank_input','top_per'] : []),'connect','cast_as','project']);
                const edge = scan.steps.at(-3).body.edge;
                assert.equal(edge.required,true);
                delete edge.required;
                edge.allow_missing=true;
                assert.equal(edge.allow_missing,true);
                assert.equal(edge.required,undefined);
                assert.throws(() => bridge.checkWire(JSON.stringify(wire)), /Union alignment requires a matched endpoint/);
                delete edge.allow_missing;
                edge.required = true;
                bridge.checkWire(JSON.stringify(wire));
                if (rank) {
                    // Replay the former client rewrite with only the join mode changed.
                    const [binding,top,connect,cast,project] = scan.steps;
                    scan.source.nodes.push(scan.source.nodes[1]);
                    assert.throws(() => bridge.checkWire(JSON.stringify(wire)), /duplicate ranking node/);
                    scan.source.nodes.pop();
                    scan.steps.push({...binding,id:'duplicate'});
                    assert.throws(() => bridge.checkWire(JSON.stringify(wire)), /duplicate rank_input/);
                    scan.steps.pop();
                    const leaf = {source:{...scan.source,nodes:scan.source.nodes.slice(0,1)},
                        steps:[{...binding,kind:'project',body:binding.body.projection}]};
                    const left = {source:{kind:'regroup',inputs:[leaf]},steps:[top]};
                    project.body.fields.push({name:'slot_key',value:{kind:'member',node:'node_0',member:'id'}});
                    const right = {source:scan.source,steps:[connect,cast,project]};
                    const body = {keys:[{left:'rank_input_0',right:'slot_key'}],mode:'expand'};
                    branch.source = {kind:'identity_join',inputs:[left,right]};
                    branch.steps.unshift({id:'join',kind:'identity_join',body});
                    bridge.checkWire(JSON.stringify(wire));
                    body.mode = 'expand_optional';
                    assert.throws(() => bridge.checkWire(JSON.stringify(wire)), /Union alignment requires a matched endpoint/);
                }
                })});
            const aligned = statementFor(alignSlot(rank,'deny_none'));
            assert.match(aligned.sql,/INNER JOIN/i);
            if (rank) assert.match(aligned.sql,/ROW_NUMBER/i);
        }
        const rankedSlots = query(`from(ic::NETWORK_DEVICE as d)
            |> top_per({key:d.name},asc(d.id),1)
            |> connect(allow_none(d->slots) as s)
            |> project({device:d.id,slot:s.id}) |> order_by(asc($.device)) |> top(5)`);
        const twice = rankedSlots.replace('allow_none','deny_none').replace('|> project','|> top_per(s,asc(s.id),1) |> project');
        const regrouped = rankedSlots.replace('allow_none','deny_none').replace('project({device:d.id,slot:s.id})','group_by(d) |> project({device:d.id,slot:count()})');
        const repeatedRank = statementFor(twice), rankGroup = statementFor(regrouped);
        const successive = twice.replace('top_per(s,asc(s.id),1)',
            'top_per(d,asc(s.id),1) |> top_per(d,asc(s.id),1) |> top_per(s,asc(s.id),1)');
        const repeatedScope = statementFor(successive);
        assert.equal(repeatedRank.sql.match(/ROW_NUMBER/gi)?.length,2);
        assert.match(rankGroup.sql,/GROUP BY/i);
        check(rankedSlots.replace('allow_none(d->slots)','d->slots'),{...bridge.model,compileProgram:inspect((response,intent)=>{
            const wire=intent;
            const edge=wire.source.inputs[0].source.inputs[0].steps.find((s:{kind:string})=>s.kind==='connect_default');
            assert.ok(edge);
            assert.equal(edge.body.edge.required,undefined);
            edge.body.edge.allow_missing=true;
            assert.throws(()=>bridge.checkWire(JSON.stringify(wire)),/conflicting implicit/);
            })});
        const slotRows = statementFor(rankedSlots);
        assert.match(slotRows.sql,/LEFT JOIN/i);
        assert.throws(() => check(rankedSlots.replace('top_per','truncate_per'),bridge.model), /top_per/);
        const chained = statementFor(rankedSlots.replace('allow_none','deny_none')
            .replace('project({device:d.id','connect(deny_none(s->device) as p) |> project({device:p.id'));
        if (dialect === 'Sqlite') {
            const db = new DatabaseSync(':memory:');
            try {
                db.exec(`CREATE TABLE EntNetworkElementView(id INTEGER PRIMARY KEY, name TEXT);
                    CREATE TABLE EnterpriseSlot(id INTEGER PRIMARY KEY, refParentNE INTEGER);
                    INSERT INTO EntNetworkElementView VALUES (1,'A'),(2,'A'),(3,'B');
                    INSERT INTO EnterpriseSlot VALUES (11,1),(12,1),(21,2);`);
                const rows = (stmt:typeof slotRows) => db.prepare(stmt.sql).all(...stmt.bindings).map(r => [r.device,r.slot]);
                assert.deepEqual(rows(slotRows),[[1,11],[1,12],[3,null]]);
                assert.deepEqual(rows(repeatedRank),[[1,11],[1,12]]);
                assert.deepEqual(rows(repeatedScope),[[1,11]]);
                assert.deepEqual(rows(rankGroup),[[1,2]]);
                assert.deepEqual(rows(chained),[[1,11],[1,12]]);
            } finally { db.close(); }
        }
        const ranked = query(`
            from(ic::SERVER_KPI as k)
            |> top_per(k,desc(k.ts),1)
            |> filter(is_some($.memory_usage))
            |> project({device:$.res_id})
            |> count_distinct($.device)
        `).replace('Table(data=rows)', 'UseValue(ref=rows)');
        check(ranked,bridge.model);
        equivalent(ranked,ranked.replace('as k','as anchor').replace('top_per(k,desc(k.', 'top_per(anchor,desc(anchor.'));
        check(ranked.replace('count_distinct($.device)','distinct() |> count_distinct($.device)'),bridge.model);
        check(ranked.replace('count_distinct($.device)','group_by({}) |> project({n:count()})').replace('UseValue(ref=rows)', 'Table(data=rows)'),bridge.model);
        assert.throws(() => check(ranked.replace('top_per','truncate_per'),bridge.model), /top_per/);

        const relative = (condition:string) => query(`
            from(ic::NETWORK_DEVICE_KPI as k)
            |> group_by(k)
            |> project({id:k.res_id,cpu:avg(k.cpu_usage)})
            |> filter(${condition}) |> order_by(desc($.cpu),asc($.id)) |> top(4)
        `);
        function filterSql(condition:string) {
            let filtered:unknown;
            check(relative(condition),{...bridge.model,compileProgram:inspect((response,intent)=>{
                const result=response.shape;
                filtered=result.plan;
                })});
            return bridge.bind(filtered,[]).sql;
        }
        for (const predicate of ['$.cpu == max($.cpu)','$.cpu > avg($.cpu)','$.cpu > avg($.cpu,$.id)']) {
            const keep=filterSql(`(${predicate}) |> unwrap_or(True)`);
            const drop=filterSql(`(${predicate}) |> unwrap_or(False)`);
            assert.equal(keep,filterSql(`allow_none(${predicate})`));
            assert.equal(drop,filterSql(`deny_none(${predicate})`));
            assert.notEqual(keep,drop);
        }

        // The ranking CTE and the main query share a single packed statement.
        // A placeholder is local to its fragment, even in a reused prefix.
        const slot = dialect === 'Postgres' ? '$1' : dialect === 'Sqlite' ? '?1' : '?';
        const prefix = [{sql: `WITH a AS (SELECT ${slot}, ${slot}), `, bindings: dialect === 'Uql' ? [11, 11] : [11]},
                        {sql: `b AS (SELECT ${slot}), `, bindings: [22]},
                        {sql: `r AS (SELECT ${slot}), `, bindings: [55]},
                        {sql: `ranked AS (SELECT ${slot} FROM r) `, bindings: [66]}];
        const checked = {columns: [], prefix, sql: `SELECT ${slot} FROM a,b,ranked`, bindings: [33],
            total_sql: `SELECT ${slot} FROM a,b,ranked`, total_bindings: [44]};
        const synthetic = {checked, constants: new Map(), parameterTypes: new Map()};
        const page = bridge.bind(synthetic, []);
        const head = dialect === 'Postgres' ? [11, 22, 55, 66] : [11, 11, 22, 55, 66];
        assert.deepEqual(page.bindings, [...head, 33]);
        if (dialect === 'Postgres') {
            assert.equal(page.sql, 'WITH a AS (SELECT $1, $1), b AS (SELECT $2), r AS (SELECT $3), ranked AS (SELECT $4 FROM r) SELECT $5 FROM a,b,ranked');
        }
        assert.deepEqual(bridge.bind(synthetic, [], true).bindings, [...head, 44]);

        if (dialect === 'Sqlite') {
            const union = `data rows=query! {
                from_union!(ic::AbstractDevice,ic::ALL_DEVICES as d)
                |> filter(d.resource_domain == ic::ResourceDomain::Server || d.resource_domain == ic::ResourceDomain::Storage)
                |> project({id:d.device_id})
                |> order_by(asc($.id)) |> top(5)
            };answer tree! {Answer [Table(data=rows)]};`;
            bridge.startProofs();
            check(union,bridge.model);
            const proofs=JSON.parse(JSON.stringify(bridge.proofs()));
            bridge.resetProofs();
            assert.ok(!('templates' in proofs));
            const tpl = proofs.resolutions.at(-1)[1].queries.at(-1).result.plan;
            const fullSql = [...(tpl.prefix ?? []), tpl].map(part=>part.sql).join('\n');
            assert.equal((fullSql.match(/UNION ALL/g) ?? []).length,1);
            const replay=await replayModel(proofs);
            try { check(union,replay.model); } finally { await replay.close(); }

            bridge.startProofs();
            for(const source of [siteName,matchedSlot,deviceName,namedDevice,rankedSlots,twice,regrouped,directRank,projectedFans,projectedExists,alignSlot(slotRank,'deny_none')])check(source,bridge.model);
            const groupedReplay=await replayModel(JSON.parse(JSON.stringify(bridge.proofs())));
            bridge.resetProofs();
            try {
                for(const source of [siteName,matchedSlot,deviceName,namedDevice,rankedSlots,twice,regrouped,directRank,projectedFans,projectedExists,alignSlot(slotRank,'deny_none')])check(source,groupedReplay.model);
            } finally { await groupedReplay.close(); }

            const reject = (bad: unknown) => assert.throws(() => bridge.checkWire(JSON.stringify(bad)), ModelCheckFailure);
            const inputs = wire.source.inputs;
            for (const source of [
                {inputs}, {kind: 'unknown', inputs}, {kind: 'identity_join', inputs: []},
                {kind: 'identity_join', inputs: [scan]}, {kind: 'identity_join', inputs: [...inputs, scan]},
                {kind: 'union_all', inputs}, {kind: 'lookup_identity', inputs}, {kind: 'regroup', inputs},
            ]) reject({...wire, source});
            const child = (node: unknown) => ({...wire, source: {...wire.source, inputs: [nested, node]}});
            reject(child({...scan, source: {...scan.source, inputs}}));
            reject(child({...scan, source: null}));
            reject(child({nodes: scan.source.nodes, root: scan.source.root, steps: scan.steps}));
            assert.doesNotThrow(() => bridge.checkWire(encoded.json));

            // Real ontology_ic.wasm row-evidence navigation end-to-end checks
            // (all proof & nullability validation lives in lab-ontology)
            const checkAndBind = (src: string) => {
                let checkedPlan: unknown;
                check(src, {...bridge.model, compileProgram:inspect((response,intent)=>{
                    const result=response.shape;
                    checkedPlan = result.plan;
                    })});
                return bridge.bind(checkedPlan, []).sql;
            };
            const renamedNavSql = checkAndBind(query(`
                from(ic::NETWORK_DEVICE as d)
                |> project({dev: d.id})
                |> connect(deny_none($->site) as st)
                |> project({dev: $.dev, sid: st.id})
                |> order_by(asc($.dev)) |> top(5)
            `));
            assert.ok(renamedNavSql.length > 0);
            check(query(`
                from(ic::NETWORK_DEVICE as d)
                |> group_by({dev: d.id})
                |> project({dev: $.dev, n: count()})
                |> connect(deny_none($->site) as st)
                |> project({dev: $.dev, sid: st.id, n: $.n})
                |> order_by(asc($.dev)) |> top(5)
            `), bridge.model);
            assert.throws(() => check(query(`
                from(ic::NETWORK_DEVICE as d)
                |> group_by({cls: d.device_class})
                |> project({cls: $.cls, n: count()})
                |> connect(deny_none($->site) as st)
                |> project({cls: $.cls, sid: st.id, n: $.n})
                |> order_by(asc($.cls)) |> top(5)
            `), bridge.model));
            const refNavSql = checkAndBind(query(`
                from(ic::NETWORK_PORT as p)
                |> project({dev: deny_none(p.parent_device_id)})
                |> connect(deny_none($->site) as st)
                |> project({dev: $.dev, sid: st.id})
                |> order_by(asc($.dev)) |> top(5)
            `));
            assert.ok(refNavSql.length > 0);
            assert.throws(() => check(query(`
                from(ic::NETWORK_PORT as p)
                |> project({dev: p.parent_device_id})
                |> connect(deny_none($->site) as st)
                |> project({dev: $.dev, sid: st.id})
                |> order_by(asc($.dev)) |> top(5)
            `), bridge.model), /可空/);
            check(query(`
                from(ic::NETWORK_DEVICE as d)
                |> project({dev: d.id})
                |> connect(deny_none($->site) as st)
                |> connect(deny_none(st->tenant) as tn)
                |> project({dev: $.dev, tid: tn.id})
                |> order_by(asc($.dev)) |> top(5)
            `), bridge.model);
            assert.throws(() => check(query(`
                from(ic::NETWORK_DEVICE as d)
                |> project({dev: d.id})
                |> connect(allow_none($->site) as st)
                |> connect(deny_none(st->tenant) as tn)
                |> project({dev: $.dev, tid: tn.id})
                |> order_by(asc($.dev)) |> top(5)
            `), bridge.model), /可空/);
        }
        if (dialect === 'Uql') {
            const bindQuery = (src: string) => {
                let checkedPlan: unknown;
                check(src, {...bridge.model, compileProgram:inspect((response,intent)=>{
                    const result=response.shape;
                    checkedPlan = result.plan;
                    })});
                const bound = bridge.bind(checkedPlan, []);
                return {sql: bound.sql, bindings: bound.bindings};
            };
            for (const projected of [false, true]) {
                const body = (zoneArg: string) => query(`
                    from(ic::NETWORK_DEVICE_KPI as k)
                    ${projected ? '|> project({ts: k.ts})' : ''}
                    |> project({bucket: time_bucket(${projected ? '$.ts' : 'k.ts'}, BucketUnit::Hour${zoneArg})})
                    |> order_by(asc($.bucket)) |> top(5)
                `);
                const implicit = bindQuery(body(''));
                const explicitUtc = bindQuery(body(', TimeZone("UTC")'));
                const explicitEtcUtc = bindQuery(body(', TimeZone("Etc/UTC")'));
                assert.deepEqual(explicitUtc, implicit);
                assert.deepEqual(explicitEtcUtc, implicit);
            }
        }
        console.log(dialect, 'recursive inputs, source locations and fragment bindings passed');
    } finally {
        await bridge.close();
    }
}

const directory = mkdtempSync(join(tmpdir(), 'dari-sql-'));
try {
    writeFileSync(join(directory, 'cases.txt'), 'queries.dari\n');
    writeFileSync(join(directory, 'queries.dari'), `
        data prev_data = query! {
            from(ic::TENANT as t)
            |> group_by({}) |> project({n:count()}) |> into_opt()
        };
        data total = map_opt(prev_data, $.n);
        data result = query! {
            from(ic::TENANT as t)
            |> group_by({key:t.id})
            |> project({key:$.key, share:ratio(count(),total)})
            |> filter(deny_none($.share > Ratio(0.25))) |> order_by(desc($.share),asc($.key)) |> fit_to_view()
        };
        answer tree! {Answer [Table(data=result)]};`);
    await generateSql(['--model', artifact, '-o', directory, '-f', 'sqlite,postgres,uql', '@'+join(directory,'cases.txt')]);
    for (const dialect of ['sqlite', 'postgres', 'uql']) {
        const text = readFileSync(join(directory, dialect, 'queries.sql'), 'utf8');
        const sections = [...text.matchAll(/^--- data (.+)$/gm)].map(match=>match[1]);
        assert.deepEqual(sections, ['prev_data', 'result', 'result.total']);
        const slots = [...text.matchAll(/^--- bindings: (.+)$/gm)].map(match=>JSON.parse(match[1]));
        assert.deepEqual(slots[0], {1:{type:'Int',value:1}});
        const filters = {
            1:{type:'Int',ref:'prev_data'},
            2:{type:'Float',value:0.25},
        };
        assert.deepEqual(slots[1], {
            ...filters,
            3:{type:'Int',value:20},
            4:{type:'Int',value:0},
        });
        assert.deepEqual(slots[2], filters);
    }
} finally {
    rmSync(directory, {recursive:true, force:true});
}

// Single-worker WasmGC knowledge + contract SSOT and query-oriented route bridge smoke test
{
    const payload = await fetchWasmGcKnowledge(artifact);
    assert.ok(payload.knowledge);
    assert.ok(payload.contractModel);
    const sampleCard=infoContracts(payload.contractModel,[{id:'sample',kind:'Symbol',symbol:'ic::DeviceMemorySample'}]);
    const sample=sampleCard.sample as {typeContract:{cast:{dimensions:{name:string;type_name:string}[]}}};
    for(const name of ['memory_usage','cpu_usage']){
        assert.equal(sample.typeContract.cast.dimensions.find(d=>d.name===name)?.type_name,'Option(Percent)');
    }
    const collected = await collectProgrammedKnowledge(payload.knowledge);
    const index = derivePublishedKnowledge(collected.graph, undefined, collected.vocabulary);
    index.knowledge.abstractDatasetUnions = readUnionSets(payload.abstract_dataset_unions,
        dataset => Object.hasOwn(index.knowledge.datasets, dataset));
    const discovery = discoverConcepts(index.knowledge, {queries:[{entity:'机框'}]});
    assert.equal(discovery.queries[0].abstractDatasetUnions[0].id, 'ic::CHASSIS');
    const chassis = readPoints(index.knowledge, {ids:['ic::CHASSIS']}).items[0];
    assert.deepEqual(chassis.facts.datasets, ['datasets/frame','datasets/source_SYS_Chassis']);
    assert.match(chassis.facts.description, /ic::ChassisRunningStatus::Normal/);
    const [alarm, sourceAlarm] = readPoints(index.knowledge, {ids:[
        'datasets/current_alarm/dimensions/alarm_sequence_number',
        'datasets/current_alarm/dimensions/source_alarm_sequence_number',
    ]}).items;
    assert.ok(alarm.names.includes('告警流水号'));
    assert.ok(sourceAlarm.names.includes('告警设备流水号'));
    assert.match(sourceAlarm.doc, /对接系统或对接设备分配/);
    const labels = readPoints(index.knowledge, {ids:[
        'datasets/current_alarm/dimensions/classified_resource_type',
        'datasets/current_alarm/dimensions/reported_product_name',
        'datasets/current_alarm/dimensions/reported_resource_domain',
        'datasets/current_alarm/dimensions/domain',
        'datasets/frame/dimensions/manufacturer',
        'datasets/network_device/dimensions/manufacturer',
    ]}).items;
    assert.deepEqual(new Set(labels[0].names), new Set(['设备类型','网元类型']));
    assert.deepEqual(labels.slice(1).map(item => item.names[0]),
        ['产品型号','告警登记资源域','领域','机框厂商','设备厂商']);
    const portCard = infoContracts(payload.contractModel, [{id: 'datasets/port', kind: 'Dataset', dataset: 'port'}]);
    const portInfo = portCard['datasets/port'] as {evidenceTargets?: {member: string; targets: string[]}[]; navigations?: unknown[]};
    assert.ok(portInfo.evidenceTargets?.some(t => t.member === 'parent_device_id' && t.targets.includes('ic::NETWORK_DEVICE')));
    assert.ok((portInfo.navigations?.length ?? 0) > 0);
    const unionRoutes=await routesByDatasetSymbol(index.knowledge,
        {from:'ic::ALL_DEVICES',to:'ic::NETWORK_INTERFACE_KPI'},
        async points=>infoContracts(payload.contractModel,points),payload.contractModel);
    assert.ok(unionRoutes.data.paths.some(p=>p.nodes.join('/')==='datasets/network_device/datasets/port/datasets/interface_kpi'),JSON.stringify(unionRoutes.data.paths.map(p=>p.nodes)));
    assert.ok(unionRoutes.data.paths.some(p=>p.nodes[0]===unionRoutes.data.from));
    const route = await routesByDatasetSymbol(
        index.knowledge,
        {from: 'ic::NETWORK_PORT', to: 'ic::SITE'},
        async points => infoContracts(payload.contractModel, points),
        payload.contractModel,
    );
    assert.ok(route.referenceBridges?.some(b => b.member === 'parent_device_id' && b.nextRole === 'site'));
    console.log('WasmGC RPC knowledge+contract SSOT and query-oriented discovery smoke test passed');
}
