import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {createDelivery} from '@local/dari-core';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import {DeliveryRegistry} from '../packages/dari/src/deliveries.ts';
import type {SqliteExecutor} from '../packages/dari-model/src/sqlite-executor.ts';

const model=process.argv[2]??new URL('../../../dist/dari_ic.wasm',import.meta.url).pathname;
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE NetworkDeviceKPI AS
  WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<240)
  SELECT i%30 AS cpuUsage,'trend' AS resId,
    strftime('%Y-%m-%dT%H:%M:%fZ','2026-12-01','+'||i||' minutes') AS ts FROM seq`);
const sqlite:SqliteExecutor={
  async read(page,count){
    const rows=db.prepare(page.sql).all(...page.bindings as SQLInputValue[]);
    const total=count?Number(Object.values(db.prepare(count.sql).get(...count.bindings as SQLInputValue[])!)[0]):undefined;
    return {rows,total};
  },
  async close(){}
};
const source=`data trend=query! {
  from(ic::NETWORK_DEVICE_KPI as k)
  |> filter(k.res_id == ic::NetworkDeviceById("trend"))
  |> project({ts:k.ts,cpu:k.cpu_usage}) |> order_by(asc($.ts)) |> fit_to_view()
};
data cfg={x:"ts",value:"cpu"};
answer tree! {Answer [
  LineChart(data=trend,spec={x:$.ts,value:$.cpu}),
  LineChart(data=trend,spec={x:"ts",value:"cpu"}),
  LineChart(data=trend,spec=cfg),
  AreaChart(data=trend,spec=cfg),
  Table(data=trend),
  BarChart(data=trend,spec={category:$.ts,value:$.cpu})
]};`;
const integration=await createIntegration({model,dialect:'Sqlite',sqlite});
const registry=new DeliveryRegistry();
try{
  const p=integration.checkProgram(source);
  const session=createDelivery(p,{}, {model:integration.executor,contextContractId:p.contextContractId});
  const answer=await session.renderAnswer();
  const views=p.execution.manifest.views;
  const widgets=registry.open(answer.deliveryId,session,answer.answerWidgets!,views);
  assert.equal(widgets.length,6);
  const update=(widget:typeof widgets[number])=>{
    assert.ok('instanceId' in widget);
    return registry.update({deliveryId:answer.deliveryId,instanceId:widget.instanceId,revision:1,offset:0,windowSize:200});
  };
  let expected;
  for(const chart of widgets.slice(0,4)){
    assert.equal(chart.hasOverview,true);
    assert.deepEqual(views[chart.viewId],views[widgets[0].viewId]);
    const slice=await update(chart);
    assert.equal(slice.windowSize,200);
    assert.equal(slice.chartPayload?.viewGranularity,'overview');
    expected??=slice.chartPayload.dataRows;
    assert.deepEqual(slice.chartPayload.dataRows,expected);
  }
  for(const bounded of widgets.slice(4)){
    assert.equal(views[bounded.viewId].state.windowSize.max,100);
    await assert.rejects(update(bounded),/Invalid viewport range/);
  }
}finally{
  registry.dispose();
  await integration.close();
  db.close();
}
