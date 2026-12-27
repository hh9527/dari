import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {check, resolve} from '@local/dari-core';
import {createIntegration} from './legacy-model.ts';

const model = process.argv[2];
const postgres = process.env.DARI_TEST_POSTGRES;
if (!model || !postgres) throw Error('Pass the IC model path and set DARI_TEST_POSTGRES to a disposable PostgreSQL database');

const require = createRequire(new URL('../packages/dari-model/package.json', import.meta.url));
const {Client} = require('pg');
const client = new Client({connectionString: postgres});
const schema = 'dari_test_' + randomUUID().replaceAll('-', '');
const scoped = new URL(postgres);
scoped.searchParams.set('options', '-c search_path=' + schema);
const directory = mkdtempSync(join(tmpdir(), 'dari-postgres-'));
const database = join(directory, 'fixture.sqlite');
const seed = `CREATE TABLE "ServerDeviceKPI" ("resId" text, "tenantId" text, ts text, "memUsage" double precision);
INSERT INTO "ServerDeviceKPI" VALUES ('s1','t','1',10),('s1','t','2',85),('s2','t','1',99),('s2','t','2',NULL);
CREATE TABLE "PhysicalServerView" (id text, name text, "oriResId" text);
INSERT INTO "PhysicalServerView" VALUES ('s1','Alpha','oa'),('s2','Beta','ob'),('s3','Beta','oc');
CREATE TABLE "PhysicalServerFan" (id text, "parentResId" text, name text);
INSERT INTO "PhysicalServerFan" VALUES ('1','oa','F1'),('2','oa','F2'),('3','ob','F3');
CREATE TABLE "EntNetworkElementView" (id text, name text, "ipAddress" text,
    classification text, "unifiedStatus" text, sn text, "productName" text, manufacturer text);
INSERT INTO "EntNetworkElementView" (id, name, "ipAddress") VALUES
    ('a', 'Alpha', '10.4.2.3'), ('b', 'Beta', '10.40.2.3'), ('c', 'Beta', '10.4.2.4');
CREATE TABLE "EnterprisePhysicalLink" (id text, "aNeResId" text, "zNeResId" text, "linkStatus" integer);
INSERT INTO "EnterprisePhysicalLink" VALUES ('l1', 'b', 'b', 2), ('l2', 'b', 'c', 4);
CREATE TABLE "NetworkDeviceKPI" ("resId" bigint, "tenantId" bigint, ts TIME_TYPE,
    "cpuUsage" double precision);
INSERT INTO "NetworkDeviceKPI" VALUES
    (1, 1, '2026-02-01T01:00:00Z', 20),
    (1, 1, '2026-02-02T01:00:00Z', 40),
    (2, 1, '2026-02-02T01:00:00Z', 60);`;

// Names overlap across domains, but device IDs are globally unique.
function source(filter = '') {
    return `data devices = query! {
        from_union!(ic::AbstractDevice, [ic::NETWORK_DEVICE, ic::SERVER_DEVICE] as both)
        ${filter}
        |> project({id:both.device_id, Name:both.name})
    };
    data total = query! { devices |> count() };
    data rows = query! { devices |> order_by(asc($.Name), asc($.id)) |> top(4) };
    answer tree! {Answer [UseValue(ref=total), Table(data=rows)]};`;
}

// Swapping the two bound strings changes both the selected rows and their count.
function membership(op: 'semi_join' | 'anti_join') {
    return `data rhs = query! {
        from(ic::NETWORK_DEVICE as b)
        |> filter(b.device_name == "Beta") |> project({peer:b.id})
    };
    data rows = query! {
        from(ic::NETWORK_DEVICE as a)
        |> filter(a.device_name ${op === 'semi_join' ? '!=' : '=='} "Alpha")
        |> project({id:a.id, label:a.device_name})
        |> filter(${op === 'semi_join' ? '' : '!'}exists(rhs))
        |> order_by(asc($.id)) |> top(1)
    }; answer tree! {Answer [Table(data=rows)]};`;
}

const grouped = `data rows = query! {
    from(ic::NETWORK_DEVICE_KPI as a)
    |> group_by({day: time_bucket(a.ts, CalendarUnit::Day)})
    |> project({day: $.day, cpu: avg(a.cpu_usage)})
    |> order_by(asc($.day)) |> top(5)
}; answer tree! {Answer [Table(data=rows)]};`;

const paired = `data rows = query! {
    from(ic::NETWORK_DEVICE_KPI as a)
    |> pair(from(ic::NETWORK_DEVICE_KPI as b))
    |> filter(deny_none(a.cpu_usage < ic::CpuUtilization(30.0)))
    |> group_by({before:a,after:b})
    |> project({before: avg(a.cpu_usage), after: avg(b.cpu_usage)})
    |> order_by(desc(difference($.after, $.before))) |> top(1)
}; answer tree! {Answer [Table(data=rows)]};`;

const integrations: Awaited<ReturnType<typeof createIntegration>>[] = [];
let seeded = false;
try {
    const disk = new DatabaseSync(database);
    try { disk.exec(seed.replace("TIME_TYPE", "text")); } finally { disk.close(); }
    await client.connect();
    await client.query('CREATE SCHEMA ' + schema);
    seeded = true;
    await client.query('SET search_path TO ' + schema);
    await client.query(seed.replace("TIME_TYPE", "timestamptz"));
    integrations.push(await createIntegration({model, database}));
    integrations.push(await createIntegration({model, postgres: scoped.href}));
    const a = {id:'a', Name:'Alpha'}, server = {id:'s1', Name:'Alpha'};
    const b = {id:'b', Name:'Beta'}, c = {id:'c', Name:'Beta'}, second = {id:'s2', Name:'Beta'};
    for (const [draft, total, rows] of [
        [source(), 6, [a, server, b, c]],
        [source('|> filter_in!(ic::NETWORK_DEVICE as a, a.name == "Beta" || a.name == "Beta")'), 5, [server, b, c, second]],
        [source('|> filter_in!(ic::NETWORK_DEVICE as a, in_subnet(a.ip_address_ipv4, "10.4.0.0/16") |> unwrap_or(False))'), 5, [a, server, c, second]],
    ] as const) {
        const output = await Promise.all(integrations.map(async integration => {
            const program = integration.checkProgram(draft);
            assert.ok(program.bindings.get('rows')?.type.inner?.fields?.Name);
            const result = await resolve(program, {}, {
                model: integration.executor,
                contextContractId: integration.options.contextContractId
            });
            assert.equal(result.values.total, total);
            assert.deepEqual(result.values.rows, rows);
            return result.answer;
        }));
        assert.equal(output[1], output[0]);
    }
    for (const [draft, expected] of [
        [`data rows=query! {
            from(ic::NETWORK_DEVICE as a)
            |> filter(a.device_name == "Alpha" ||
                exists(a->links as l, deny_none(l.physical_link_status == ic::PhysicalLinkStatus::Fault)))
            |> project({id:a.id})
            |> order_by(asc($.id)) |> top(5)
        };answer tree! {Answer [Table(data=rows)]};`, /共 2 条/],
        [`data rows=query! {
            from(ic::SERVER_KPI as k)
            |> connect(deny_none(k->device) as d)
            |> top_per({device:d.id},desc(k.ts),1)
            |> filter(deny_none(k.mem_usage > ic::MemoryUtilization(80.0)))
            |> connect(deny_none(d->fans) as fan)
            |> project({dev_name:d.name,fan_name:fan.server_fan_name,mem:k.mem_usage})
            |> order_by(asc($.dev_name),asc($.fan_name)) |> top(100)
        };answer tree! {Answer [Table(data=rows)]};`, /共 2 条[\s\S]*F1[\s\S]*F2/],
        [`data rows=query! {
            from(ic::SERVER_DEVICE as d)
            |> connect(deny_none(d->fans) as f)
            |> project({id:d.id,fan:f.server_fan_name})
            |> order_by(desc($.fan)) |> top(2)
            |> project({fan:$.id,label:$.fan})
        };answer tree! {Answer [Table(data=rows)]};`, /共 3 条，展示 2 条[\s\S]*F3[\s\S]*F2/],
        [membership('semi_join').replace('filter(exists(rhs))','connect(deny_none(rhs))')
            .replace('project({peer:b.id})','group_by(b) |> project({peer:b.id,n:count()})'),
            /共 2 条，展示 1 条[\s\S]*\| b \| Beta \| b \| 1 \|/],
        [membership('semi_join'), /共 2 条，展示 1 条[\s\S]*\| b \| Beta \|/],
        [membership('anti_join'), /共 1 条[\s\S]*\| a \| Alpha \|/],
        [grouped, /2026-02-02 00:00:00 .*50%/],
        [paired, /共 1 条[\s\S]*20% \| 30%/],
        [grouped.replace('avg(a.cpu_usage)', 'max(a.cpu_usage)'), /60%/],
        [grouped.replace('time_bucket(a.ts, CalendarUnit::Day)', 'time_bucket(a.ts, CalendarUnit::Day, TimeZone("America/New_York"))'), /2026-01-31 05:00:00 .*20%/],
    ] as const) {
        const output = await Promise.all(integrations.map(async integration => {
            const program = check(draft, integration.checker, integration.options);
            return (await resolve(program, {}, {
                model: integration.executor,
                contextContractId: integration.options.contextContractId
            })).answer;
        }));
        assert.equal(output[1], output[0]);
        assert.match(output[1], expected);
    }
    const grid = `data grid=query! {from(ic::NETWORK_DEVICE_KPI as k)
        |> group_by({day:k.ts,device:k.res_id}) |> project({day:$.day,device:$.device,n:count()})
        |> pivot({index:$.day,columns:$.device,values:$.n,max_columns:1,rank_columns:[desc(sum($.n)),asc($.device)]})
    };answer tree! {Answer []};`;
    const [sqliteGrid,pgGrid] = await Promise.all(integrations.map(async integration=>{
        const program=check(grid,integration.checker,integration.options);
        const result=await integration.executor.execute(program.bindings.get('grid')!.modelPlan,[]);
        return result.pivot!.map(row=>row.cells);
    }));
    assert.deepEqual(pgGrid,sqliteGrid);
    assert.deepEqual(pgGrid,[[[1,1]],[[1,1]]]);
    console.log('PostgreSQL and SQLite agree on UTC grouping and ranked sparse Pivot packing');
    console.log('SQLite and PostgreSQL agree on model unions, semi_join, anti_join, bindings, same-name devices, ordering, and counts');
} finally {
    await Promise.all(integrations.map(integration => integration.close()));
    if (seeded) await client.query('DROP SCHEMA ' + schema + ' CASCADE');
    await client.end();
    rmSync(directory, {recursive: true, force: true});
}
