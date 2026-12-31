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

// Phase 1 regressions: zero from_union!, clear narrow vs filter_in!, neutral UnionSetRelation navigation
const phase1Union = renderInfo({}, {data:{items:[
  {
    kind:'UnionSet', id:'demo::ALL',
    facts:{
      rowType:'demo::Base', all:'demo::ALL', datasets:['a','b'],
      datasetSymbols:['demo::A','demo::B'],
      traits:[{symbol:'demo::Managed',member:'items',datasets:['a'],datasetSymbols:['demo::A']}],
      relations:[{symbol:'demo::OWNER',fromRole:'owner',toRole:'items',peer:'site',peerSymbol:'demo::SITE',
        cardinality:{from:'Many0',to:'Optional'},coverage:[{dataset:'a',symbol:'demo::A',status:'mapped'}]}],
    },
  },
  {
    kind:'UnionTrait', id:'demo::Managed',
    facts:{
      member:'items', datasets:['a'], datasetSymbols:['demo::A'],
      traits:[{symbol:'demo::Managed',rowTypes:['demo::Base']}],
    },
  },
  {
    kind:'Type', id:'types/Base',
    facts:{},
    dari:{
      type:'demo::Base',
      cast:{dimensions:[],measures:[],sources:['demo::A','demo::B']},
      memberList:{symbol:'demo::ALL',members:['demo::A','demo::B'],scopes:['demo::ALL'],traits:['demo::Managed']},
    },
  },
  {
    kind:'UnionSetRelation', id:'demo::OWNER',
    facts:{
      source:'demo::ALL', defaultScope:'demo::ALL',
      relations:[{symbol:'demo::OWNER',fromRole:'owner',toRole:'items',peer:'site',peerSymbol:'demo::SITE',
        cardinality:{from:'Many0',to:'Optional'},coverage:[{dataset:'a',symbol:'demo::A',status:'mapped'}]}],
    },
  },
]}} as Parameters<typeof renderInfo>[1]).map(b => b.text).join('\n\n');
assert.doesNotMatch(phase1Union, /from_union!/);
assert.match(phase1Union, /from\(demo::ALL as d\)/);
assert.match(phase1Union, /\|> narrow\(demo::Base \+ demo::Managed\)/);
assert.match(phase1Union, /排除未实现/);
assert.match(phase1Union, /filter_in!/);
assert.match(phase1Union, /connect\(allow_none\(d->owner\) as target\)/);
assert.match(phase1Union, /connect\(deny_none\(d->owner\) as target\)/);
assert.doesNotMatch(phase1Union, /反向用 `connect\(deny_none\(/);
