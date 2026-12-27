import assert from 'node:assert/strict';
import {DatabaseSync} from "node:sqlite";
import {closeTestModel,compile,resolve} from './support.ts';
import {check} from '../packages/dari-core/src/index.ts';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';

const source = `
data rows = table([{cls:"A",n:1},{cls:"B",n:2},{cls:"C",n:3}]);
data labels = [{value:"A",label:"同一标签"},{value:"B",label:"同一标签"}];
data found = "A".lookup!(labels) |> unwrap_or("其他");
answer tree! {Answer [
 Table(data=rows,spec={value_labels:{cls:$.cls.lookup!(labels) |> unwrap_or("其他")}}),
 BarChart(data=rows,spec={category:$.cls,value:$.n,value_labels:{cls:lookup!($.cls,labels) |> unwrap_or("其他")}})
]};
`;
const checked=compile(source);
const result=await resolve(checked);
assert.deepEqual(result.values.rows,[{cls:'A',n:1},{cls:'B',n:2},{cls:'C',n:3}]);
assert.match(result.dataDocument, /cls,n\n同一标签,1\n同一标签,2\n其他,3/);
assert.match(result.dataDocument, /\| 同一标签 \| 1 \|/);
assert.throws(()=>check(source.replace('{value:"A"','{value:1'),undefined,{host:dariHost}),/lookup key type|same type/);

const summarySource=`data rows=table([{n:0,hidden:99},{n:2,hidden:88},{n:0,hidden:77}]);
answer tree! {Answer [Table(data=rows,spec={columns:[$.n],labels:{n:"子项数"}})]};`;
const summary=await resolve(compile(summarySource),{},{tableStatistics:true});
assert.match(summary.dataDocument,/子项数　非空 3，零值 2，非零 1，最小 0，最大 2，合计 2/);
assert.doesNotMatch(summary.dataDocument,/hidden|99/);
assert.doesNotMatch(summary.answer,/仅统计/);

const seriesSource = `
data points = table([{hour:1,port:"a",rate:10},{hour:1,port:"b",rate:20}]);
data picked = table([{value:"a",device:"设备甲",iface:"端口一"},{value:"b",device:"设备乙",iface:"端口一"}]);
answer tree! {Answer [LineChart(data=points,spec={
 x:$.hour,series:$.port,value:$.rate,value_labels:{port:$.port.lookup!(picked,["device","iface"])}
})]};
`;
const seriesResult=await resolve(compile(seriesSource));
assert.match(seriesResult.dataDocument,/设备甲 \/ 端口一/);
assert.match(seriesResult.dataDocument,/设备乙 \/ 端口一/);
assert.deepEqual(seriesResult.values.points.map((row:{port:string})=>row.port),['a','b']);
assert.throws(()=>check(seriesSource.replace('"device","iface"','"device","missing"'),undefined,{host:dariHost}),/has no column missing/);
assert.throws(()=>check(seriesSource.replaceAll('iface:"端口一"','iface:1'),undefined,{host:dariHost}),/column iface requires String or Option\(String\); got Int/);

const line = (labels: string) => `data rows=table([{bucket:1,cpu:23}]);
answer tree! {Answer [LineChart(data=rows,spec={x:$.bucket,value:$.cpu,${labels}})]};`;
assert.throws(()=>check(line('labels:{bucket:"时间",cpu:"CPU"}'),undefined,{host:dariHost}),
  /spec.labels is only supported on Table.*spec.x_label or spec.value_label.*True or False/u);
assert.throws(()=>check(line('style:{labels:{bucket:"时间",cpu:"CPU"}}'),undefined,{host:dariHost}),
  /spec.style.labels 必须是 true 或 false/u);
assert.doesNotThrow(()=>check(line('x_label:"时间",value_label:"CPU",style:{labels:True}'),undefined,{host:dariHost}));
await closeTestModel();
