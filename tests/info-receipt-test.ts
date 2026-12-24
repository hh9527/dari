import assert from 'node:assert/strict';
import {renderInfo} from '../packages/dari-model/src/info-receipt.ts';

const result=renderInfo({}, {data:{items:[{
  kind:'Type',id:'types/DegreesCelsius',dari:{symbol:'ic::DegreesCelsius'},
  facts:{representation:'Newtype(Float)',unit:{symbol:'°C'}}
}]}} as Parameters<typeof renderInfo>[1]);
assert.match(JSON.stringify(result), /type DegreesCelsius = struct\(Float\)/);
assert.match(JSON.stringify(result), /unit = °C/);

const union=renderInfo({}, {data:{items:[{
  kind:'UnionSet',id:'demo::ALL',
  facts:{datasets:['a','b','c'],constants:{a:[['kind','X'],['partial','P']],b:[['kind','X']],c:[['kind','Y']]}}
}]}} as Parameters<typeof renderInfo>[1]);
assert.match(union[0].text,/成员数据集 3 个，`kind` 有 2 个不同的成员常量值/);
assert.doesNotMatch(union[0].text,/`partial` 有/);

const dimension = (variants: string[]) => renderInfo({}, {data:{items:[{
  kind:'Dimension', id:'datasets/device/dimensions/status', facts:{},
  dari:{symbol:'status',type:'Option(ic::DeviceStatus)',variants,variantLabels:{Normal:'正常',Offline:'离线'}}
}]}} as Parameters<typeof renderInfo>[1])[0].text;
assert.match(dimension(['ic::DeviceStatus::Normal','ic::DeviceStatus::Offline']), /取值 Normal\(正常\) \/ Offline\(离线\)/);
assert.doesNotMatch(dimension(Array.from({length:9},(_,i)=>`State${i}`)), /取值/);
