import {testQueryDiagnostics} from './frontend-diagnostics.mjs';
import assert from 'node:assert/strict';

export function testDisplay(prove) {
  testQueryDiagnostics(prove);
  const rows = 'data rows = table([{name:"A", group_id:"S", count:1, rate:2.5}]);';
  const labels = 'data names = table([{value:"A", label:"甲", detail:"一", rank:1}]);';
  function check(figure, expected, declarations = rows) {
    const source = `${declarations}\nanswer tree! {Answer [${figure}]};`;
    const result = prove(source);
    const errors = result.issues.filter(issue => issue.severity !== 'Warning');
    const detail = `${figure}\n${JSON.stringify(errors)}`;
    if (expected) {
      assert.ok(errors.some(issue => issue.code === 'component-type' && expected.test(issue.message)), detail);
      assert.equal(result.artifact, null, detail);
    } else {
      assert.deepEqual(errors, [], detail);
      const {manifest,executable} = result.artifact;
      assert.equal(manifest.root,'answer',detail);
      assert.equal(manifest.nodes[manifest.root].kind,'tree',detail);
      assert.ok(typeof executable==='string' && executable.length>0,detail);
    }
  }
  const table = spec => `Table(data=rows,spec={${spec}})`;
  const dates=`data stamp=instant_from_epoch_millis(0); data day=LocalDate("2026-12-26");
    data rows=table([{stamp:stamp,day:day}]); data tz=TimeZone("UTC");
    data fmt={time_zone:tz,date_style:DateStyle::Time}; data alias=fmt;
    data bad="UTC"; data absent:Option(TimeZone)=None;`;
  for(const show of [format=>`UseValue(ref=stamp,format=${format})`,format=>table(`formats:{stamp:${format}}`)]){
    check(show('alias'),undefined,dates);
    check(show('{time_zone:TimeZone("UTC")}'),undefined,dates);
    check(show('{time_zone:bad}'),/nonnullable TimeZone/,dates);
    check(show('{time_zone:absent}'),/nonnullable TimeZone/,dates);
    check(show('{time_zone:stamp}'),/nonnullable TimeZone/,dates);
    check(show('{date_style:CalendarUnit::Day}'),/date_style/,dates);
    check(show('{zone:tz}'),/unknown time format/,dates);
    check(show('{time_zone:tz,time_zone:tz}'),/duplicate time format/,dates);
  }
  check('if let Some(tz)=maybe [UseValue(ref=stamp,format={time_zone:tz})] else []',
    /nonnullable TimeZone/,dates+'data maybe=1/2;');
  check('UseValue(ref=day,format={date_style:DateStyle::Date})',undefined,dates);
  check('UseValue(ref=day,format={time_zone:tz})',/LocalDate/,dates);
  check('UseValue(ref=day,format={date_style:DateStyle::Time})',/date_style/,dates);
  check('UseValue(ref=bad,format=alias)',/Instant or LocalDate/,dates);
  check('UseValue(ref=x,precision=n)',undefined,'data x=1;data n=1+2;');
  check('UseValue(ref=x,precision=n)',/precision/,'data x=1;data n=6+7;');
  check(table('columns:[$.name,"count"],labels:{name:"设备"},precision:2'));
  check(table('titel:"标题"'), /unknown Table option titel/);
  check(table('title:"a", "title":"b"'), /duplicate spec title/);
  check(table('columns:[]'), /nonempty list/);
  check(table('columns:[$.name,"name"]'), /duplicate Table column/);
  check(table('labels:{name:"a",name:"b"}'), /duplicate labels name/);
  check(table('labels:{missing:"标题"}'), /unknown display column missing/);
  check(table('labels:{name:" "}'), /nonempty text/);
  check(table('precision:13'), /precision/);
  check(table('formats:{name:{}}'), /time format requires/);
  check(table('scales:{count:{factor:2,unit:"台"}}'));
  check(table('scales:{count:{factor:0.5 * 2,unit:"台"}}'));
  check(table('scales:{count:{factor:0,unit:"台"}}'), /positive factor/);
  check(table('scales:{count:{factor:-1,unit:"台"}}'), /positive factor/);
  check(table('scales:{name:{factor:1,unit:"台"}}'), /numeric storage/);
  const wide = `data rows = table([{${Array.from({length:16}, (_,i) => `c${i}:${i}`).join(',')}}]);`;
  check('Table(data=rows)', /15 displayed columns/, wide);
  check(table('columns:[$.c0,$.c15]'), undefined, wide);

  const lookup = expr => table(`value_labels:{name:${expr}}`);
  check(lookup('$.name.lookup!(names,["label","detail"]) |> unwrap_or("其他")'), undefined, rows + labels);
  check(lookup('$.name.lookup!([{value:"A",label:"甲"}])'));
  check(lookup('$.name.lookup!([{value:"A",label:"甲"},{value:"A",label:"乙"}])'), /duplicate lookup key/);
  check(lookup('$.group_id.lookup!(names)'), /match its label key/, rows + labels);
  check(lookup('$.name.lookup!(names,["rank"])'), /String columns/, rows + labels);
  check(lookup('$.name.lookup!(names,["absent"])'), /unknown display column absent/, rows + labels);
  check(lookup('$.name.lookup!(names)'), /incompatible label key/, rows + 'data names=table([{value:1,label:"一"}]);');
  const capacity = n => rows + `data names=table([${Array.from({length:n}, (_,i) => `{value:"${i}",label:"L"}`).join(',')}]);`;
  check(lookup('$.name.lookup!(names)'), undefined, capacity(100));
  check(lookup('$.name.lookup!(names)'), /presentation-bound/, capacity(101));

  const series = n => `data rows=table([${Array.from({length:11}, (_,i) => `{x:${i},g:"${i%n}",v:1}`).join(',')}]);`;
  const lines = 'LineChart(data=rows,spec={x:$.x,series:$.g,value:$.v})';
  check(lines, undefined, series(10));
  check(lines, /line-series-bound/, series(11));
  const alias = lines.replace('data=rows','data=alias');
  check(alias, undefined, series(10)+'data alias=rows;');
  check(alias, /line-series-bound/, series(11)+'data alias=rows;');
  const remote = (limit, filter='') => `data rows=query! {
    from(ic::NETWORK_DEVICE_KPI as k) ${filter}
    |> project({x:k.ts,g:k.res_id,v:k.cpu_usage})
    |> order_by(asc($.x),asc($.g)) |> ${limit}};`;
  check(lines, /viewport-long-table-series/, remote('fit_to_view()'));
  check(lines, /line-series-bound/, remote('top(11)'));
  check(lines, /line-series-bound/, remote("top(11)", `|> filter(k.device_name == "A" || k.device_name == "B")`));
  check(lines, undefined, remote('top(11)',
    '|> filter(k.res_id == ic::NetworkDeviceById("a") || k.res_id == ic::NetworkDeviceById("b"))'));
  check('LineChart(data=rows,x=$.count,value=$.rate)');
  check('LineChart(data=rows,spec={x:$.name,value:$.rate,style:{labels:True}})');
  check('LineChart(data=rows,spec={x:$.name,series:[{value:$.rate,label:"速率",unit:""}]})');
  check('LineChart(data=rows,spec={x:$.name})', /requires value/);
  check('LineChart(data=rows,spec={x:$.name,value:$.rate,y:$.rate})', /unknown LineChart option y/);
  check('LineChart(data=rows,spec={x:$.name,value:$.rate,style:{bogus:1}})', /unknown style option bogus/);
  check('LineChart(data=rows,spec={x:$.name,value:$.rate,x_axis:Axis::Value})', /numeric x/);
  check('BarChart(data=rows,spec={category:$.name,value:$.count})');
  check('BarChart(data=rows,spec={value:$.count})', /requires category/);
  check('GroupedBarChart(data=rows,spec={category:$.name,value:$.count})', /requires series/);
  check('PieChart(data=rows,spec={x:$.name,value:$.count})');
  check('PieChart(data=rows,spec={x:$.name,value:$.name})', /numeric mapping name/);
  check('ScatterChart(data=rows,spec={x:$.name,value:$.rate})', /numeric mapping name/);
  check('Histogram(data=rows,spec={value:$.rate})');
  check('Heatmap(data=rows,spec={x:$.name,value:$.count})', /requires series/);
  check('Sankey(data=rows,spec={x:$.name,series:$.group_id})');
}
