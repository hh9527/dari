import assert from 'node:assert/strict';
import type {SQLInputValue} from 'node:sqlite';
import {createPure} from '../packages/dari-core/src/pure.ts';
import {scheduler} from '../packages/dari-core/src/scheduler.ts';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import {loadArtifact} from '../packages/dari-model/src/artifact-loader.ts';

// Use the real compiler, validator and scheduler. Count requests at the SQL
// boundary so an eager dependency fails even when the final value is correct.
const cases = [
  ['case_when(True,1,n)',1,0],
  ['case_when(False,1,n)',42,1],
  ['case_when(False,n,1)+1',2,0],
  ['yes |> unwrap_or(n)',1,0],
  ['no |> unwrap_or(n)',42,1],
  ['yes |> or(case_when(True,maybe,maybe)) |> unwrap_or(2)',1,0],
  ['no |> or(maybe) |> unwrap_or(2)',42,1],
  ['do {let n=1;case_when(True,n,alias)}',1,0],
  ['do {let y=1;case_when(False,n,y)}',1,0],
  ['do {let n=alias; do {let n=1; n}}',1,0],
  ['do {let n=n+1; n}',43,1],
  ['do {let n=alias; yes |> unwrap_or(n)}',1,0],
  ['do {let n=alias; no |> unwrap_or(n)}',42,1],
  ['do {let n=1; let a=do {let n=alias; 2}; n+a}',3,0],
  ['case_when(True,n,0) + (no |> unwrap_or(n))',84,1],
] as const;

if (process.argv[2]) for (const dialect of ['Sqlite','Uql'] as const) {
  const compiler = await createIntegration({model:process.argv[2],checkOnly:true,dialect});
  const artifacts = [];
  try {
    for (const [expr,expected,requests] of cases) {
      const source = `data n=query! {from(ic::NETWORK_DEVICE as d) |> count()};
        data alias=n; data t=table([{v:1}]); data r=t |> into_opt();
        data yes=map_opt(r,$.v); data no:Option(Int)=None;
        data maybe=case_when(True,n,no); data x=${expr};
        answer tree! {Answer [UseValue(ref=x)]};`;
      artifacts.push({expr,expected,requests,artifact:compiler.compile(source)});
    }
  } finally { await compiler.close(); }
  for (const {expr,expected,requests,artifact} of artifacts) {
    const calls:string[] = [];
    const host = scheduler(loadArtifact(artifact),{
      pure:createPure(),read(){throw Error('Unexpected read')},
      async query(id){calls.push(id);return 42},
      publish:(_,v)=>v,failure(_,error){throw error},
    });
    await host.root();
    assert.equal(await host.demand('x'),expected,expr);
    assert.deepEqual(calls,requests ? ['n'] : [],expr);
  }
  console.log(dialect,cases.length,'lazy scalar dependency checks passed');
}

// Check actual SQL statements as well as scheduler requests. The viewport
// counter fetches one page and its count, shared by all consumers.
if (process.argv[2]) {
  const {DatabaseSync} = await import('node:sqlite');
  const {resolve} = await import('../packages/dari-core/src/runtime.ts');
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE EntNetworkElementView(id TEXT PRIMARY KEY); INSERT INTO EntNetworkElementView VALUES ('a'),('b')");
  const statements:string[] = [];
  const host = await createIntegration({model:process.argv[2],sqlite:{
    async read(page,count) {
      statements.push(page.sql);
      const rows = db.prepare(page.sql).all(...page.bindings as SQLInputValue[]);
      if (!count) return {rows};
      statements.push(count.sql);
      const total = Number(Object.values(db.prepare(count.sql).get(...count.bindings as SQLInputValue[])!)[0]);
      return {rows,total};
    },async close(){db.close()},
  }});
  const source = (expr:string) => `data rows=query! {from(ic::NETWORK_DEVICE as d)
      |> project({id:d.id}) |> order_by(asc($.id)) |> fit_to_view()};
    data x=do {${expr}}; answer tree! {Answer [UseValue(ref=x)]};`;
  try {
    assert.throws(()=>host.checkProgram(source('let unused=rows.missing; 1')),/missing/);
    for (const [expr,value,sql,reachable] of [
      ['let unused=rows.total_count; 1',1,0,false],
      ['let a=rows.total_count; let b=a+1; 1',1,0,false],
      ['let a=rows.total_count; do {let a=1; a}',1,0,false],
      ['let a=rows.total_count; case_when(False,a,1)',1,0,true],
      ['let a=rows.total_count; case_when(True,a+a,1)',4,2,true],
      ['let a=rows.total_count; do {let a=a+1; a}',3,2,true],
    ] as const) {
      statements.length=0;
      const program=host.checkProgram(source(expr));
      const result=await resolve(program,{},{model:host.executor,contextContractId:host.options.contextContractId});
      assert.equal(result.values.x,value,expr);
      assert.equal(statements.length,sql,expr);
      assert.equal(Object.hasOwn(program.execution.manifest.nodes,'rows#total'),reachable,expr);
      if (!reachable) assert.deepEqual(Object.keys(program.execution.manifest.plans),[],expr);
    }
  } finally {await host.close()}
}
