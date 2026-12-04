import assert from 'node:assert/strict';
import {replayModel} from '../packages/dari-model/src/telora-model.ts';
import {sharedTypes} from '../packages/dari-core/src/shared-types.ts';

const codecModule='export const createCodecs=()=>({});export const presentations={};export const semantics={};';
const makeBridge=(dialect:'Uql'|'Sqlite'|'Postgres')=>replayModel({contract:{contract_id:'t',abi_version:'dari-model/v3',datasets:[],relations:[],types:[],codec_module:codecModule},implementationId:'t',dialect,templates:[]});

const parameterTemplate={
    container:'table' as const,
    receipt:{} as never,
    sql:'SELECT * FROM t WHERE ts >= :__dari_0',
    bindings:[],
    columns:[],
    max_rows:null,
};
const parameterPlan={checked:parameterTemplate,constants:new Map(),parameterTypes:new Map([[0,sharedTypes.DateTimeUtc]])};

// UQL dialect: the typed DateTimeUtc parameter converts to the engine's second-precision
// datetime text, truncating fractional milliseconds without rounding.
const uql=await makeBridge('Uql');
const bound=uql.bind(parameterPlan,['2026-11-24T19:19:28.425Z']);
assert.equal(bound.sql,'SELECT * FROM t WHERE ts >= ?');
assert.deepEqual(bound.bindings,['2026-11-24 19:19:28']);

// Whole-second input normalizes through the codec first and renders the same literal.
assert.deepEqual(uql.bind(parameterPlan,['2026-11-24T19:19:28Z']).bindings,['2026-11-24 19:19:28']);

// Sqlite and Postgres dialects keep the ISO wire form and the Postgres `$n` rewrite.
const sqlite=await makeBridge('Sqlite');
assert.deepEqual(sqlite.bind(parameterPlan,['2026-11-24T19:19:28.425Z']).bindings,['2026-11-24T19:19:28.425Z']);
const postgres=await makeBridge('Postgres');
const postgresBound=postgres.bind(parameterPlan,['2026-11-24T19:19:28.425Z']);
assert.equal(postgresBound.sql,'SELECT * FROM t WHERE ts >= $1');
assert.deepEqual(postgresBound.bindings,['2026-11-24T19:19:28.425Z']);

// A parameter of another type keeps the encoded value unchanged.
const epochPlan={checked:parameterTemplate,constants:new Map(),parameterTypes:new Map([[0,sharedTypes.EpochMillis]])};
assert.deepEqual(uql.bind(epochPlan,[1764011968425]).bindings,[1764011968425]);

// Occurrence ordering interleaves untyped allocated values with converted parameters.
const mixedTemplate={
    container:'table' as const,
    receipt:{} as never,
    sql:'SELECT ? FROM t WHERE ts >= :__dari_0 AND tenant = ?',
    bindings:['model-literal','tenant-a'],
    columns:[],
    max_rows:null,
};
const mixedPlan={checked:mixedTemplate,constants:new Map(),parameterTypes:new Map([[0,sharedTypes.DateTimeUtc]])};
const mixed=uql.bind(mixedPlan,['2026-11-24T19:19:28.425Z']);
assert.equal(mixed.sql,'SELECT ? FROM t WHERE ts >= ? AND tenant = ?');
assert.deepEqual(mixed.bindings,['model-literal','2026-11-24 19:19:28','tenant-a']);

// Non-canonical text under the DateTimeUtc type fails fast instead of reaching the engine.
const codeclessPlan={checked:parameterTemplate,constants:new Map(),parameterTypes:new Map([[0,{kind:'scalar',name:'DateTimeUtc'}]])};
assert.throws(()=>uql.bind(codeclessPlan,['2026-11-24 19:19:28']),/not canonical RFC3339/);

console.log('UQL DateTimeUtc parameter bindings convert to second-precision engine literals; other dialects keep ISO');
