import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {check, resolve} from '@local/dari-core';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import {pivotSql} from '../packages/dari-model/src/sqlite-pivot.ts';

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
const local = new DatabaseSync(':memory:');
const seed = `CREATE TABLE "EntNetworkElementView" (id text, name text, "ipAddress" text,
    classification text, "unifiedStatus" text, sn text, "productName" text, manufacturer text);
INSERT INTO "EntNetworkElementView" (id, name, "ipAddress") VALUES
    ('a', 'Alpha', '10.4.2.3'), ('b', 'Beta', '10.40.2.3'), ('c', 'Beta', '10.4.2.4');
CREATE TABLE "NetworkDeviceKPI" ("resId" bigint, "tenantId" bigint, ts TIME_TYPE,
    "cpuUsage" double precision);
INSERT INTO "NetworkDeviceKPI" VALUES
    (1, 1, '2026-02-01T01:00:00Z', 20),
    (1, 1, '2026-02-02T01:00:00Z', 40),
    (2, 1, '2026-02-02T01:00:00Z', 60);`;

function source(filter = '', terminal = 'truncate(4)') {
    return `data rows = query_remote! {
        let a = from(ic::NETWORK_DEVICE);
        let b = from(ic::NETWORK_DEVICE);
        let x = a ${filter};
        let both = union_all!(ic::DeviceBase, [x, b]);
        let projected = both |> project({id:both.device_id, Name:both.name});
        projected |> order_by(asc(projected.Name), asc(projected.id)) |> ${terminal}
    };
    answer tree! {Answer [Table(data=rows)]};`;
}

// Swapping the two bound strings changes both the selected rows and their count.
function membership(op: 'semi_join' | 'anti_join') {
    return `data rows = query_remote! {
        let a = from(ic::NETWORK_DEVICE);
        let b = from(ic::NETWORK_DEVICE);
        let lhs = a |> filter(a.device_name ${op === 'semi_join' ? '!=' : '=='} "Alpha") |> project({id:a.device_id, label:a.device_name});
        let rhs = b |> filter(b.device_name == "Beta") |> project({peer:b.device_id});
        let matched = lhs |> ${op}(rhs, lhs.id == rhs.peer);
        matched |> order_by(asc(matched.id)) |> truncate(1)
    }; answer tree! {Answer [Table(data=rows)]};`;
}

const grouped = `data rows = query_remote! {
    let a = from(ic::NETWORK_DEVICE_KPI);
    let g = a |> group_by({day: utc_bucket(a.device_kpi_ts_raw, CalendarUnit::Day)});
    let grouped = g |> project({day: g.day, cpu: avg(a.device_cpu_sample)});
    grouped |> order_by(asc(grouped.day)) |> truncate(5)
}; answer tree! {Answer [Table(data=rows)]};`;

const paired = `data rows = query_remote! {
    let a = from(ic::NETWORK_DEVICE_KPI);
    let b = from(ic::NETWORK_DEVICE_KPI);
    let combined = a |> pair(b) |> filter(deny_none(a.device_cpu_sample < ic::CpuUtilization(30.0))) |> group_by({before:a,after:b});
    let results = combined |> project({before: avg(a.device_cpu_sample), after: avg(b.device_cpu_sample)});
    results |> order_by(desc(difference(results.after, results.before))) |> truncate(1)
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
    for (const [draft, expected] of [
        [source(), /共 6 条，展示 4 条/],
        [source('|> filter(a.device_name == "Beta" || a.device_name == "Beta")'), /共 5 条，展示 4 条/],
        [source('', 'top(4)'), /\| b \| Beta \|/],
        [source('|> filter(in_subnet(a.device_ip_address_ipv4, "10.4.0.0/16") |> unwrap_or(False))'), /共 5 条，展示 4 条/],
        [membership('semi_join'), /共 2 条，展示 1 条[\s\S]*\| b \| Beta \|/],
        [membership('anti_join'), /共 1 条[\s\S]*\| a \| Alpha \|/],
        [grouped, /2026-02-02 00:00:00 .*50%/],
        [paired, /共 1 条[\s\S]*20% \| 30%/],
        [grouped.replace('avg(a.device_cpu_sample)', 'max(a.device_cpu_sample)'), /60%/],
        [grouped.replace('utc_bucket(a.device_kpi_ts_raw, CalendarUnit::Day)', 'calendar_bucket(a.device_kpi_ts_raw, CalendarUnit::Day, TimeZone("America/New_York"))'), /2026-01-31 05:00:00 .*20%/],
    ] as const) {
        const output = integrations.map(integration => {
            const program = check(draft, integration.checker, integration.options);
            if(draft.includes('union_all!'))assert.ok(program.bindings.get('rows')?.type.inner?.fields?.Name);
            return resolve(program, {}, {
                model: integration.executor,
                contextContractId: integration.options.contextContractId
            }).answer;
        });
        assert.equal(output[1], output[0]);
        assert.match(output[1], expected);
    }
    const coordinates = "SELECT * FROM (VALUES (1, 'A', 20), (2, 'B', 40), (2, 'A', 10)) AS grid";
    const grid = `SELECT column1 AS day, column2 AS name, column3 AS value FROM (${coordinates}) AS cell`;
    const options = {index: 'day', columns: 'name', values: 'value', maxRows: 2, maxColumns: 1, rankColumns: 'SumDescKeyAsc' as const};
    const sqliteGrid = local.prepare(pivotSql(grid, options)).all();
    const pgGrid = (await client.query(pivotSql(coordinates + '(day, name, value)', options, 'postgres', true))).rows;
    assert.deepEqual(pgGrid.map(row => JSON.parse(row.cells)), sqliteGrid.map(row => JSON.parse(String(row.cells))));
    assert.deepEqual(JSON.parse(pgGrid[0].cells), [['B', 40]]);
    console.log('PostgreSQL and SQLite agree on UTC grouping and ranked sparse Pivot packing');
    console.log('SQLite and PostgreSQL agree on union_all, semi_join, anti_join, bindings, duplicate rows, ordering, and counts');
} finally {
    await Promise.all(integrations.map(integration => integration.close()));
    if (seeded) await client.query('DROP SCHEMA ' + schema + ' CASCADE');
    await client.end();
    local.close();
    rmSync(directory, {recursive: true, force: true});
}
