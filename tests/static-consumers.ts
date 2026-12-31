// Explicit integration test. Supply the RFC 0006 Dari compiler as the first argument.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import {checkSource} from '../packages/dari/src/integration.ts';
import {LanguageServer} from '../packages/dari/src/lsp/server.ts';
import {positionAt} from '../packages/dari/src/lsp/protocol.ts';
import {generateSql} from '../packages/dari/src/generate-sql.ts';

const model=process.argv[2];
assert.ok(model,'Supply dari_ic.wasm');
const compiler=await createIntegration({model,checkOnly:true});
const query='// 中文 🧭\r\ndata rows=query! {from(ic::NETWORK_DEVICE as d) |> project({name:d.name}) |> order_by(asc($.name)) |> top(1)};';
const source=query+'\r\nanswer tree! {Answer [Table(data=rows)]};';
try {
 const before=compiler.bridge.stats.requests;
 const summary=checkSource({checkSummary:compiler.checkSummary,checkProgram(){throw Error('Unexpected execution loader');}},source);
 assert.equal(compiler.bridge.stats.requests,before+1);
 assert.equal(summary.declarations.get('rows')?.maxRows,1);
 assert.ok(!('bindings' in summary)&&!('execution' in summary));
 assert.throws(()=>checkSource({checkProgram(){throw Error('Unexpected execution loader');}},source),/static analysis/);
 const server=new LanguageServer({analyzeProgram:compiler.analyzeProgram});
 const uri='file:///draft.dari';
 const open=(text:string,version:number)=>server.handle('textDocument/didOpen',{textDocument:{uri,text,version}});
 open(source,1);
 const doc=server.documents.get(uri)!;
 assert.ok(!('program' in doc));
 assert.ok(doc.summary?.references.some(ref=>ref.at===source.indexOf('d.name')&&ref.symbol==='ic::NETWORK_DEVICE.name'));
 assert.ok(doc.summary?.treeNodes.some(node=>node.at===source.indexOf('Table')&&node.contract));
 open(query,2);
 assert.ok(server.documents.get(uri)?.summary?.declarations.has('rows'));
 const draft=query+'\nanswer tree! {Answer [Table(data=rows,spec={columns:[$.]})]};';
 open(draft,3);
 assert.equal(server.documents.get(uri)?.summary,undefined);
 const completion=server.handle('textDocument/completion',{textDocument:{uri},position:positionAt(draft,draft.lastIndexOf('$.')+2)}) as {items:{label:string}[]};
 assert.deepEqual(completion.items.map(i=>i.label),['name']);
 assert.equal(compiler.bridge.stats.requests,before+4);
} finally {await compiler.close();}

const directory=mkdtempSync(join(tmpdir(),'dari-static-'));
try {
 const file=join(directory,'preview.dari');
 writeFileSync(file,`// 中文 🧭
data prev_data = query! { from(ic::TENANT as t) |> group_by({}) |> project({n:count()}) |> into_opt() };
data total = map_opt(prev_data, $.n);
data result = query! {
 from(ic::TENANT as t) |> group_by({key:t.id}) |> project({key:$.key, share:ratio(count(),total)})
 |> filter(deny_none($.share > Ratio(0.25))) |> order_by(desc($.share),asc($.key)) |> fit_to_view()
};
answer tree! {Answer [Table(data=result)]};`);
 const dead=join(directory,'dead.dari');
 writeFileSync(dead,query+'\nanswer tree! {Answer []};');
 await generateSql(['--model',model,'-f','sqlite,uql,postgres','-o',directory,file,dead]);
 const manifest=JSON.parse(readFileSync(join(directory,'manifest.json'),'utf8'));
 assert.equal(manifest.results.length,6);
 for(const entry of manifest.results){
  assert.equal(entry.error,undefined);
  const sql=readFileSync(join(directory,entry.target),'utf8');
  if(entry.file===dead){assert.deepEqual(entry.queries,[]);assert.equal(sql,'');continue;}
  assert.deepEqual(entry.queries,[{name:'prev_data',line:2,deferred:[]},{name:'result',line:4,deferred:[1]},{name:'result.total',line:4,deferred:[1]}]);
  const slots=[...sql.matchAll(/^--- bindings: (.+)$/gm)].map(m=>JSON.parse(m[1]));
  const filters={1:{type:'Int',ref:'prev_data'},2:{type:'Float',value:0.25}};
  assert.deepEqual(slots,[{1:{type:'Int',value:1}},{...filters,3:{type:'Int',value:20},4:{type:'Int',value:0}},filters]);
 }
} finally {rmSync(directory,{recursive:true,force:true});}
