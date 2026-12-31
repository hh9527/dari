import {loadArtifact} from '../packages/dari-model/src/artifact-loader.ts';
import {pure} from '../packages/dari-core/src/pure.ts';
import assert from 'node:assert/strict';

function testRecovery(prove) {
  const head = '// 中文🧭\r\ndata ok=1; ';
  for (const [broken, token] of [['data bad=2 + ', ';'], ['data bad=(2 + 3', ';'],
    ['data bad=do { let local=2; local }', ''], ['data bad=(1 + 2', '']]) {
    const before = head + broken;
    const source = before + token + (token ? ' data tail=ok;' : '');
    const result = prove(source);
    assert.equal(result.artifact,null);
    assert.equal(result.parsed.text,source);
    assert.deepEqual(result.parsed.bindings.map(d=>d.symbol.name),token ? ['ok','tail'] : ['ok']);
    assert.ok(result.issues.length);
    for (const issue of result.issues) {
      assert.equal(issue.code,'syntax');
      assert.equal(issue.start_byte,Buffer.byteLength(before));
      assert.equal(issue.end_byte,Buffer.byteLength(before+token));
      const character = before.split('\n').at(-1).length;
      assert.deepEqual(issue.range,{start:{line:1,character},end:{line:1,character:character+token.length}});
    }
  }
  // A missing terminator is reported on the next declaration's first token.
  const prefix = head + 'data bad=ok\r\n';
  const result = prove(prefix+'data tail=ok; data last=absent;');
  assert.deepEqual(result.parsed.bindings.map(d=>d.symbol.name),['ok','tail','last']);
  assert.equal(result.parsed.inferences.find(d=>d.name==='tail').logical,'Int');
  assert.deepEqual(result.issues.map(i=>i.code),['syntax','unknown-binding']);
  assert.equal(result.issues[0].start_byte,Buffer.byteLength(prefix));
  assert.deepEqual(result.issues[1].range,{start:{line:2,character:24},end:{line:2,character:30}});
  const scan = 'from(ic::NETWORK_DEVICE as d)';
  for (const draft of ['from(',scan.slice(0,-1),scan,`${scan} |>`,`${scan} |> project(`,`${scan} |> filter(d.name == )};`]) {
    const partial = prove(head+'data rows=query! {'+draft);
    assert.equal(partial.artifact,null);
    assert.deepEqual(partial.parsed.bindings.map(d=>d.symbol.name),['ok']);
    assert.ok(partial.issues.length && partial.issues.every(i=>i.code==='syntax'),draft);
    assert.deepEqual(partial.hints.map(h=>h.source.dataset),draft.startsWith(scan) ? ['ic::NETWORK_DEVICE'] : []);
  }
}

function testExpressionScopes(prove) {
  const source = 'data a=1+2*3; data b=8-3-2; data c=(1+2)*3;';
  const fragment = prove(source);
  assert.deepEqual(fragment.issues,[]);
  assert.equal(fragment.artifact,null);
  const result = prove(source+' answer tree! {Answer [UseValue(ref=a),UseValue(ref=b),UseValue(ref=c)]};');
  assert.deepEqual(result.issues,[]);
  const module = loadArtifact(result.artifact);
  const invoke = (name,binary) => module.invoke(name,{values:{},local:{},context:{},inputs:{},state:{},pure:{binary}});
  // Observe the actual operand tree before reduction, including associativity.
  const trace = (op,left,right) => [op,left,right];
  assert.deepEqual(['a','b','c'].map(id=>invoke(id,trace)),[
    ['+',1,['*',2,3]],['-',['-',8,3],2],['*',['+',1,2],3],
  ]);
  assert.deepEqual(['a','b','c'].map(id=>invoke(id,pure.binary)),[7,3,9]);
  // Plain arithmetic has no runtime action. Use checked conversion steps to
  // verify the right and left subexpression spans independently of JS text.
  const located = '// 中文🧭\r\ndata a=MB(1)==convert!(GB(2*3),MB); data b=convert!(MB(8-3),GB)==GB(2);';
  const checked = prove(located);
  assert.deepEqual(checked.issues,[]);
  assert.deepEqual(checked.parsed.inferences.flatMap(d=>d.steps.map(({at,end})=>
    Buffer.from(located).subarray(at,end).toString())),['convert!(GB(2*3),MB)','convert!(MB(8-3),GB)']);

  const branch = 'answer tree! {Answer [if let Some(r)=r [UseValue(ref=r)] else [UseValue(ref=r)],UseValue(ref=r)]};';
  const scoped = prove('data r=1/2; '+branch);
  assert.deepEqual(scoped.issues,[]);
  const [outer,answer] = scoped.parsed.bindings;
  assert.deepEqual(answer.references.map(r=>r.target),
    [outer.symbol.at,answer.locals[0].at,outer.symbol.at,outer.symbol.at]);
  const isolated = branch.replace('=r [','=1/2 [');
  const errors = prove(isolated).issues.filter(i=>i.code==='unknown-binding');
  assert.deepEqual(errors.map(i=>[i.start_byte,i.end_byte]),
    [...isolated.matchAll(/ref=r/g)].slice(1).map(m=>[m.index+4,m.index+5]));
}

export function testQueryDiagnostics(prove) {
  testRecovery(prove);
  testExpressionScopes(prove);
  const source = predicate => `data daily = query! {
    from(ic::PON_OLT as o) |> connect(deny_none(o->tenant) as t)
    |> filter(${predicate}) |> project({id:o.id})
  };
  data ranked = query! {daily |> order_by(asc($.id)) |> top(5)};
  data total = query! {daily |> count()};
  answer tree! {Answer []};`;
  const errors = text => prove(text).issues.filter(i => i.severity === 'Error');
  // Compiler spans are byte offsets, editor positions are UTF-16 code units.
  const header = '// 中文🧭\r\n';
  const prefix = 'data label = "甲🧭"; data x = ';
  for (const [before, token] of [[header + prefix, ';'], [header + prefix + '// 注释\r\n  ', ';'], [header + prefix + '/* 注释\r\n */\r\n  ', ';'], [header + prefix + '(1', '']]) {
    const issue = errors(before + token).find(i => i.code === 'syntax');
    assert.ok(issue, before);
    assert.match(issue.message, /^expected .+, found /);
    assert.equal(issue.start_byte, Buffer.byteLength(before));
    assert.equal(issue.end_byte, Buffer.byteLength(before + token));
    const lines = before.split('\n');
    const line = lines.length - 1, character = lines[line].length;
    assert.deepEqual(issue.range, {start:{line,character}, end:{line,character:character + token.length}});
  }
  const binding = errors(header + prefix + 'missing;').find(i => i.asset === 'x');
  assert.ok(binding);
  assert.deepEqual(binding.range, {start:{line:1,character:prefix.length}, end:{line:1,character:prefix.length + 7}});
  for (const policy of ['deny_none','allow_none']) {
    const call = `${policy}(t.name)`;
    const text = source(`${call} == "甲"`);
    const issues = errors(text);
    assert.deepEqual(issues.map(i => [i.asset,i.code]), [['daily','predicate-policy-type']]);
    const [issue] = issues;
    assert.equal(Buffer.from(text).subarray(issue.start_byte,issue.end_byte).toString(),call);
    assert.ok(issue.suggestion.includes(`${policy}(t.name == target)`));
    assert.deepEqual(errors(source(`${policy}(t.name == "甲")`)),[]);
  }
  // An inlined filter is type-checked only when a consumer requests a proof.
  const wrong = source('t.id == "甲"');
  assert.deepEqual(errors(wrong).map(i => [i.asset,i.code]), [['daily','model-parameter-type']]);
  const independent = source('t.name == "甲"').replace('order_by(asc($.id)) |> ','');
  assert.deepEqual(errors(independent).map(i => i.asset), ['ranked']);
}
