import assert from 'node:assert/strict';

export function testQueryDiagnostics(prove) {
  const source = predicate => `data daily = query! {
    from(ic::PON_OLT as o) |> connect(deny_none(o->tenant) as t)
    |> filter(${predicate}) |> project({id:o.id})
  };
  data ranked = query! {daily |> order_by(asc($.id)) |> top(5)};
  data total = query! {daily |> count()};
  answer tree! {Answer []};`;
  const errors = text => prove(text).issues.filter(i => i.severity === 'Error');
  // Compiler spans are byte offsets, editor positions are UTF-16 code units.
  const header = '# 中文🧭\r\n';
  const prefix = 'data label = "甲🧭"; data x = ';
  for (const [before, token] of [[header + prefix, ';'], [header + prefix + '# 注释\r\n  ', ';'], [header + prefix + '(1', '']]) {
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
