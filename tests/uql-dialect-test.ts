import {fixtureProgram} from '../packages/dari-core/src/testing/model.ts';
import {reply,type Ast} from './surface-fixture.ts';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {resolveDialect} from '../packages/dari-model/src/dialect.ts';
import {loadUqlExecutor} from '../packages/dari-model/src/uql-executor.ts';

// 方言解析：缺省沿用连接推导，显式声明必须与连接一致。
assert.equal(resolveDialect({}), 'Sqlite');
assert.equal(resolveDialect({postgres: true}), 'Postgres');
assert.equal(resolveDialect({dialect: 'uql'}), 'Uql');
assert.equal(resolveDialect({dialect: 'UQL'}), 'Uql');
assert.equal(resolveDialect({dialect: 'sqlite'}), 'Sqlite');
assert.equal(resolveDialect({dialect: 'postgres', postgres: true}), 'Postgres');
assert.equal(resolveDialect({dialect: '', postgres: true}), 'Postgres');
assert.throws(() => resolveDialect({dialect: 'postgres'}), /requires a PostgreSQL connection/);
assert.throws(() => resolveDialect({dialect: 'uql', postgres: true}), /requires the postgres dialect/);
assert.throws(() => resolveDialect({dialect: 'sqlite', postgres: true}), /requires the postgres dialect/);
assert.throws(() => resolveDialect({dialect: 'mysql'}), /must be one of sqlite, postgres, uql: mysql/);
assert.throws(() => resolveDialect({dialect: 1}), /must be one of sqlite, postgres, uql/);
console.log('方言解析：缺省推导、显式覆盖与连接一致性');

// 执行器加载：模块契约由 loadUqlExecutor 复核，调用方只拿到满足接口的对象。
const directory = mkdtempSync(join(tmpdir(), 'dari-uql-executor-'));
const write = (name: string, source: string) => { const path = join(directory, name); writeFileSync(path, source); return path; };
const good = write('good.mjs', `
export function openUqlExecutor(options) {
  return {read(page, count) { return {rows: [{sql: page.sql, bindings: page.bindings, count: count?.sql ?? null, model: options.model ?? null}], total: 3}; }, async close() {}};
}`);
const missing = write('missing.mjs', 'export const other = 1;');
const invalid = write('invalid.mjs', 'export function openUqlExecutor() { return {read() { return {}; }}; }');
const object = write('object.mjs', 'export const openUqlExecutor = () => 42;');
try {
  assert.equal(await loadUqlExecutor(undefined), undefined);
  const options = {model: '/models/ic.wasm'};
  const executor = await loadUqlExecutor(good, options);
  assert.deepEqual(await executor.read({sql: 'SELECT ?', bindings: [1]}, {sql: 'SELECT COUNT(*)', bindings: []}),
    {rows: [{sql: 'SELECT ?', bindings: [1], count: 'SELECT COUNT(*)', model: '/models/ic.wasm'}], total: 3});
  assert.equal((await executor.read({sql: 'SELECT ?', bindings: [1]})).total, 3);
  await executor.close();
  await assert.rejects(() => loadUqlExecutor(missing, options), /must export openUqlExecutor/);
  await assert.rejects(() => loadUqlExecutor(invalid, options), /must provide read\(\) and close\(\)/);
  await assert.rejects(() => loadUqlExecutor(object, options), /must return a UqlExecutor/);
} finally {
  rmSync(directory, {recursive: true, force: true});
}
console.log('UQL 执行器：空路径、工厂契约与 read/close 校验');

// 异步并发与 SQLite async worker 回归测试
import {DatabaseSync} from 'node:sqlite';
import {check, resolve, type ModelPort} from '../packages/dari-core/src/index.ts';
import {openSqlite} from '../packages/dari-model/src/sqlite-executor.ts';

{
  let inFlight = 0;
  let peakInFlight = 0;
  const asyncModel: ModelPort = {
    contractId: 'async-uql-v1',
    implementationId: 'async-uql-v1',
    datasets: {
      'demo::Item': {
        kind: 'dataset', id: 'item', symbol: 'demo::Item',
        members: {id: {symbol: 'id', kind: 'dimension', id: 'id', owner: 'item', type: {kind: 'scalar', name: 'String'}}},
      },
    },
    compileProgram:fixtureProgram,
    compileSurface(ast) {
      assert.deepEqual(ast.steps.map((s:Ast)=>s.name),['project','order_by','top']);
      const limit=ast.steps.at(-1).args[0].value;
      assert.equal(limit,1);
      return reply('async-uql-v1',ast,{
        element: {kind: 'schema', fields: {id: {kind: 'scalar', name: 'String'}}},
        container: 'table', minRows: 0, maxRows: limit,
        plan: {},
      });
    },
    async execute() {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise(r => setTimeout(r, 40));
      inFlight--;
      return {rows: [{id: 'ok'}], columns: [{name: 'id', type: 'String', nullable: false}], max_rows: 1};
    },
  };
  const prog = check('data r = query! { from(demo::Item as x) |> project({id: x.id}) |> order_by(asc($.id)) |> top(1) }; answer tree! { Answer [Table(data = r)] };', asyncModel);
  const [a, b] = await Promise.all([
    resolve(prog, {}, {model: asyncModel}),
    resolve(prog, {}, {model: asyncModel}),
  ]);
  assert.match(a.answer, /ok/);
  assert.match(b.answer, /ok/);
  assert.ok(peakInFlight >= 2, 'Expected concurrent async execute() calls to overlap, got peak=' + peakInFlight);
  console.log('异步执行契约：并发 resolve() 可重叠执行（peak=' + peakInFlight + '）');
}

{
  const sqDir = mkdtempSync(join(tmpdir(), 'dari-sqlite-worker-'));
  const dbPath = join(sqDir, 'test.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE t (id TEXT, n INTEGER); INSERT INTO t VALUES (\'a\', 1), (\'b\', 2), (\'c\', 3);');
  db.close();
  const sq = openSqlite(dbPath);
  try {
    const p1 = await sq.read({sql: 'SELECT id, n FROM t ORDER BY n LIMIT ?', bindings: [2]});
    assert.deepEqual(p1, {rows: [{id: 'a', n: 1}, {id: 'b', n: 2}]});
    const p2 = await sq.read({sql: 'SELECT id, n FROM t ORDER BY n LIMIT ?', bindings: [2]}, {sql: 'SELECT COUNT(*) AS total FROM t', bindings: []});
    assert.deepEqual(p2, {rows: [{id: 'a', n: 1}, {id: 'b', n: 2}], total: 3});
  } finally {
    await sq.close();
    rmSync(sqDir, {recursive: true, force: true});
  }
  console.log('SQLite 异步 worker：分页、SAVEPOINT 精确计数与关闭回收通过');
}
