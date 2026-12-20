import assert from 'node:assert/strict';
import {readPoints,renderInfo} from '@local/dari-model';
const enumItem={id:'types/Level',kind:'Type',facts:{variants:[{name:'High',names:['High','旧名称']}]},
 dari:{typeSymbol:'demo::Level',variants:['demo::Level::High']}};
assert.match(renderInfo({}, {data:{items:[enumItem]}})[0].text!,/High, # 旧名称/);
const published={...enumItem,dari:{...enumItem.dari,variantLabels:{High:'高'}}};
const declaration=renderInfo({}, {data:{items:[published]}})[0].text!;
assert.match(declaration,/High, # 高/);
assert.doesNotMatch(declaration,/旧名称/);
const facts={nullable:false,offset:0,ops:['Eq'],filters:['Eq'],canonical_order:['A'],order:['A'],doc:'',predicate:null,requires:[],formula:{op:'Eq',value:null,parts:[]},expression:{text:'``` literal'},description:'x'.repeat(20000)};
const value={data:{items:[{id:'datasets/a/dimensions/x',kind:'Dimension',node:'datasets/a',path:['dimensions','x'],dataset:'a',dimension:'x',facts}],errors:[{id:'missing',error:'Unknown point'}]}};
const before=JSON.stringify(value),text=renderInfo({},value)[0].text!;
assert.match(text,/## datasets\/a\/dimensions\/x/);assert.match(text,/query: dataset="a", dimension="x"/);
assert(!text.includes('- node:'));assert(!text.includes('- path:'));assert(!text.includes('- filters:'));assert(!text.includes('- order:'));assert(!text.includes('- predicate:'));
assert(text.includes('- nullable: false'));assert(text.includes('- offset: 0'));assert(text.includes('- requires: []'));
assert(text.includes('"value":null'));assert(text.includes('"parts":[]'));assert(text.includes('````json'));
assert(text.includes('x'.repeat(20000)));assert(text.includes('读取失败：Unknown point'));assert.equal(JSON.stringify(value),before);
const different=renderInfo({}, {data:{items:[{id:'x',kind:'Dimension',facts:{ops:['Eq'],filters:['Ne'],canonical_order:['A'],order:['B']}}]}})[0].text!;
assert(different.includes('- filters:'));assert(different.includes('- order:'));
console.log('Info Markdown: exact query names, alias equality, literals, expressions, errors and untruncated definitions passed');

const computed=renderInfo({}, {data:{items:[{
  id:'datasets/alarm/measures/score',kind:'Measure',
  dari:{dataset:'demo::alarm',symbol:'score',type:'Int'},
  facts:{aggregate:'Count',computed:{op:'Add',left:'severe_count',right:'critical_count'}}
}]}})[0].text!;
assert.match(computed,/计算口径 severe_count \+ critical_count/);
assert.doesNotMatch(computed,/统计查询范围内的记录数|aggregate = Count/);

const predicate={member:'kind',equals:'demo::Kind::Child'};
const id={kind:'dimension',symbol:'id',type:'String'};
const name={kind:'dimension',symbol:'name',type:'String',capabilities:{orderable:true}};
const parent={
 id:'datasets/parent',kind:'Dataset',
 facts:{virtualSubDatasets:[{dataset:'datasets/child',datasetSymbol:'demo::CHILD',predicate}]},
 dari:{dataset:'demo::PARENT',rowType:'demo::Parent',members:[id,name,{...id,symbol:'parent_only'}]},
};
const child={
 id:'datasets/child',kind:'Dataset',
 facts:{virtualSubDataset:{parent:parent.id,parentSymbol:parent.dari.dataset,rowType:parent.dari.rowType,predicate}},
 dari:{dataset:'demo::CHILD',rowType:'demo::Child',members:[id,{...name,capabilities:{orderable:false}},{...id,symbol:'child_only'}]},
};
const together=renderInfo({}, {data:{items:[child,parent]}})[0].text!;
assert.equal(together.match(/kind == demo::Kind::Child/g)?.length,1);
assert.equal(together.match(/- `id: String`/g)?.length,1);
const childText=together.split('\n## demo::PARENT')[0];
assert.match(childText,/1 个同名同契约成员/);
assert.match(childText,/父数据集独有成员 `parent_only`/);
assert.match(childText,/- `name: String`/);
assert.match(childText,/- `child_only: String`/);
const alone=renderInfo({}, {data:{items:[child]}})[0].text!;
assert.match(alone,/- `id: String`/);
assert.match(alone,/kind == demo::Kind::Child/);

const union={
 id:'demo::ALL',rowType:'demo::Base',names:['device'],datasets:['a','b'],
 members:[{dataset:'a',fields:[['kind','']] as [string,string][],
  constants:[['kind','demo::Kind::A']] as [string,string][]},{dataset:'b',fields:[]}],
 relations:[{symbol:'demo::belongs_to_site',fromRole:'site',toRole:'devices',peer:'site',members:[{dataset:'a',relation:'demo::a_site'}]}]
};
const unionInfo=readPoints({datasets:{},types:{},relations:{},tools:{},items:[],abstractDatasetUnions:new Map([[union.id,union]])},
 {ids:[union.id,'demo::belongs_to_site']});
assert.equal(unionInfo.errors,undefined);
const unionText=renderInfo({}, {data:unionInfo})[0].text!;
assert.match(unionText,/kind = demo::Kind::A/);
assert.match(unionText,/d->site/);
assert.match(unionText,/尚未建模 `datasets\/b`/);
