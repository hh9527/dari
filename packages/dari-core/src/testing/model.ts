import type {DatabasePort} from '../database.ts';
import {createHash} from 'node:crypto';
import type {Type} from '../compiler.ts';
import type {Node} from '../syntax.ts';
import {MAX_RESULT_ROWS} from '../plan.ts';
import {ModelCheckFailure,storage,type DatasetSymbol,type MemberSymbol,type ModelPort,type SurfaceCheck,type ProofReceipt,type CheckedIntent,type ResultColumn} from '../model.ts';

// Small executable model fixture, independent of any production model.
export function createFixtureModel(database?:Pick<DatabasePort,'query'>){
    const present=(t:Type)=>t.kind==='option'?t.inner!:t;
    const optional=(t:Type):Type=>t.kind==='option'?t:{kind:'option',inner:t};
    const string:Type={kind:'scalar',name:'String'},number:Type={kind:'scalar',name:'Float'};
    const deviceId:Type={kind:'nominal',name:'demo::DeviceId',inner:string};
    const tenantId:Type={kind:'nominal',name:'demo::TenantId',inner:string};
    const dataset:DatasetSymbol={kind:'dataset',id:'fixture/device_kpi',symbol:'demo::DeviceKpi',members:{
        device_id:{symbol:'device_id',kind:'dimension',id:'device_id',owner:'fixture/device_kpi',type:deviceId},
        name:{symbol:'name',kind:'dimension',id:'name',owner:'fixture/device_kpi',type:string},
        tenant_id:{symbol:'tenant_id',kind:'dimension',id:'tenant_id',owner:'fixture/device_kpi',type:tenantId},
        cpu_usage:{symbol:'cpu_usage',kind:'measure',id:'cpu_usage',owner:'fixture/device_kpi',type:optional(number)}
    }};
    const stats={checks:0,executions:0};
    type Slot={kind:'literal';value:any}|{kind:'parameter';index:number;type:Type};
    type Prepared={sql:string;slots:Slot[];columns:ResultColumn[];max_rows?:number;viewport?:boolean};
    const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"';
    function fail(message:string):never{throw Error(message);}
    const mapping:Record<string,string>={device_id:'"id"',name:'"name"',tenant_id:'"tenant"',cpu_usage:'AVG("cpu")'};
    const operators=new Map([['==','='],['!=','<>'],['>','>'],['>=','>='],['<','<'],['<=','<=']]);
    function compare(op:string,left:Type,right:Type,measure:boolean){
        const operator=operators.get(op)??fail('Unsupported model operator '+op);
        const a=present(left),b=present(right);
        const numeric=(t:Type)=>['Int','Float'].includes(t.name??'');
        if((a.kind!==b.kind||a.name!==b.name)&&!(numeric(a)&&numeric(b)))fail('Model predicate compares incompatible business types');
        if(!numeric(a)&&!['==','!='].includes(op))fail('Model type does not allow ordered comparison');
        if(right.kind==='option'||left.kind==='option'&&!measure)fail('Fixture predicates require a nonnullable threshold');
        return operator;
    }
    type Filter={sql:string;measure:boolean};
    type Order={key:string;member:MemberSymbol;direction:'Asc'|'Desc'};
    function prepare(output:Record<string,MemberSymbol>,filter:Filter|undefined,order:Order[],take:number|undefined,
        slots:Slot[],resultKind:'into_opt'|'into_one'|undefined,receipt:ProofReceipt,viewport=false):CheckedIntent{
        const members=Object.values(output);
        if(!members.length)fail('Model query requires a projection');
        const dimensions=members.filter(m=>m.kind==='dimension');
        const aggregate=members.some(m=>m.kind==='measure')||filter?.measure||order.some(t=>t.member.kind==='measure');
        const sql=(m:MemberSymbol)=>mapping[m.id];
        let text='SELECT '+Object.entries(output).map(([name,m])=>sql(m)+' AS '+quote(name)).join(', ')+' FROM "devices"';
        if(filter&&!filter.measure)text+=' WHERE '+filter.sql;
        if(aggregate&&dimensions.length)text+=' GROUP BY '+[...new Set(dimensions.map(sql))].join(', ');
        if(filter?.measure)text+=' HAVING '+filter.sql;
        for(const {member} of order)if(aggregate&&member.kind==='dimension'&&!dimensions.includes(member))fail('Model ordering uses an ungrouped dimension');
        if(order.length)text+=' ORDER BY '+order.map(t=>sql(t.member)+' '+t.direction.toUpperCase()).join(', ');
        if(take!==undefined)text+=' LIMIT '+take;
        const single=aggregate&&!dimensions.length;
        const maxRows=viewport?MAX_RESULT_ROWS:single?1:take;
        if(resultKind==='into_opt'&&maxRows!==1)fail('into_opt requires a proven result bound <= 1');
        if(resultKind==='into_one'&&(!single||filter?.measure))fail('into_one requires a proven exact bound 1..=1');
        const fields=Object.fromEntries(Object.entries(output).map(([name,m])=>[name,m.type]));
        const columns=Object.entries(fields).map(([name,t])=>({name,...storage(t)}));
        return {resultKind,element:{kind:'schema',fields},container:viewport?'viewport':'table',receipt,maxRows,
            ...(viewport?{viewport:{default_limit:10,max_limit:MAX_RESULT_ROWS},hasTotal:true}:{}),
            ...(resultKind==='into_one'?{minRows:1}:{}),
            plan:{sql:text,slots,columns,max_rows:maxRows,...(viewport?{viewport:true}:{})} satisfies Prepared};
    }
    const compileSurface:SurfaceCheck=(ast,environment)=>{
        const source=ast.start,root=source?.args?.[0];
        const table=root?.k==='bind'?root.value:root;
        if(ast.k!=='query'||ast.bindings?.length||ast.relations?.length||source?.k!=='call'||source.name!=='from'||source.args.length!==1||
            table?.k!=='ref'||table.path.length!==1||table.path[0]!==dataset.symbol)
            fail('from cannot use '+(table?.path?.[0]??source?.name)+' in the single-table fixture');
        const alias=root.k==='bind'?root.name:'$';
        const references:ReturnType<SurfaceCheck>['references']=[];
        if(root.k==='bind')references.push({at:root.nameAt,alias,dataset:dataset.symbol});
        const parameters:ReturnType<SurfaceCheck>['parameters']=[];
        const slots:Slot[]=[];
        const output:Record<string,MemberSymbol>=Object.create(null);
        const order:Order[]=[];
        let filter:Filter|undefined,take:number|undefined,resultKind:'into_opt'|'into_one'|undefined;
        function member(n:Node):MemberSymbol{
            const local=n.k==='projection'&&n.path.length===1;
            if(!local&&(n.k!=='ref'||n.path.length!==2||n.path[0]!==alias))fail('Expected a member of '+alias);
            const key=n.path.at(-1);
            if(!Object.hasOwn(dataset.members,key))fail('Unknown fixture member '+key);
            references.push({at:n.at,alias,dataset:dataset.symbol,member:key});
            return dataset.members[key];
        }
        function operand(n:Node){
            if(n.k==='projection'||n.k==='ref'&&n.path[0]===alias){
                const m=member(n);
                return {sql:mapping[m.id],type:m.type,measure:m.kind==='measure'};
            }
            if(n.k==='literal'&&['String','Int','Float','Bool'].includes(n.literal)){
                slots.push({kind:'literal',value:n.value});
                return {sql:'?',type:{kind:'scalar',name:n.literal},measure:false};
            }
            if(n.k!=='ref'||!n.path.length)fail('Expected a fixture scalar');
            const name=n.path.join('.');
            const ext=environment.find(e=>e.name===name)??fail('Unknown external name '+name);
            const scalar:Type={kind:'scalar',name:ext.logical};
            const type=ext.nullable?optional(scalar):scalar;
            let index=parameters.findIndex(p=>p.name===name);
            if(index<0)index=parameters.push({name,logical:ext.logical})-1;
            slots.push({kind:'parameter',index,type});
            return {sql:'?',type,measure:false};
        }
        const steps:Node[]=ast.steps;
        let viewport=false;
        for(const step of steps){
            const [arg]=step.args;
            if(step.name==='truncate')throw new ModelCheckFailure([{code:'truncate-removed',message:'truncate has been removed; use top or fit_to_view'}]);
            if(step.name==='pair'&&arg?.name==='from'&&arg.args[0]?.name===alias)fail('Duplicate alias '+alias);
            if(step.name==='into_opt'||step.name==='into_one'){
                if(step.args.length||step!==steps.at(-1))fail(step.name+' requires no arguments and must be terminal');
                resultKind=step.name;
                continue;
            }
            if(take!==undefined)fail('take is terminal in a model query');
            const projected=Object.keys(output).length>0;
            if(step.name==='filter'){
                if(filter||projected||step.args.length!==1||arg.k!=='binary')fail('Fixture supports one comparison before project');
                const left=operand(arg.left),right=operand(arg.right);
                const op=compare(arg.op,left.type,right.type,left.measure);
                filter={sql:`(${left.sql} ${op} ${right.sql})`,measure:left.measure||right.measure};
            }else if(step.name==='project'){
                if(projected||step.args.length!==1||arg.k!=='object'||!arg.fields.length)fail('Model projection requires a nonempty record');
                for(const field of arg.fields){
                    if(Object.hasOwn(output,field.name))fail('Duplicate projection '+field.name);
                    output[field.name]=member(field.value);
                }
            }else if(step.name==='order_by'){
                if(!projected||order.length||!step.args.length)fail('Model ordering requires a projection');
                for(const term of step.args){
                    const ref=term.args?.[0];
                    if(!['asc','desc'].includes(term.name)||term.args?.length!==1||ref.k!=='projection'||ref.path.length!==1)fail('Expected projected ordering');
                    order.push({key:ref.path[0],member:output[ref.path[0]]??fail('Unknown projected model field '+ref.path[0]),direction:term.name==='asc'?'Asc':'Desc'});
                }
            }else if(step.name==='top'){
                if(step.args.length!==1||arg.k!=='literal'||arg.literal!=='Int'||!Number.isInteger(arg.value)||arg.value<1||arg.value>MAX_RESULT_ROWS)
                    fail('top requires a positive static integer <= '+MAX_RESULT_ROWS);
                if(!projected||!order.length&&Object.values(output).some(m=>m.kind==='dimension'))fail('Model query requires order_by');
                take=arg.value;
            }else if(step.name==='fit_to_view'){
                if(step.args.length||step!==steps.at(-1))fail('fit_to_view requires no arguments and must be terminal');
                if(!order.length)fail('fit_to_view requires order_by');
                viewport=true;
            }else fail('Unsupported fixture operation '+step.name);
        }
        const receipt={contractId:model.contractId,inputDigest:createHash('sha256').update(JSON.stringify({ast,environment},(key,value)=>['at','end','sourceStart','keyEnd','nameAt','roleAt'].includes(key)?undefined:value)).digest('hex'),
            consumedStepIds:steps.map((step,i)=>`${i}:${step.name}`)};
        const shape=prepare(output,filter,order,take,slots,resultKind,receipt,viewport);
        stats.checks++;
        const checked={...shape,ordering:order.map(({key,direction})=>({key,direction:direction==='Asc'?'asc' as const:'desc' as const}))};
        return {shape:checked,parameters,dependencies:parameters.map(p=>p.name),references};
    };
    const model:ModelPort & {compileSurface:SurfaceCheck}={
        contractId:'dari-fixture-v2',
        implementationId:'dari-fixture-implementation-v2',
        types:{'demo::DeviceId':deviceId,'demo::TenantId':tenantId},
        datasets:{'demo::DeviceKpi':dataset},
        compileSurface,compileProgram:fixtureProgram,
        execute(plan:unknown,parameters:unknown[],includeTotal,viewport){
            stats.executions++;
            const checked=plan as Prepared;
            const bindings=checked.slots.map(slot=>{
                const v=slot.kind==='literal'?slot.value:parameters[slot.index];
                if(v===undefined)fail('Missing model parameter');
                // Value constraints live at bind time; the fixture's CPU domain is 0..100.
                if(slot.kind==='parameter'&&present(slot.type).name==='Float'&&(typeof v!=='number'||!Number.isFinite(v)||v<0||v>100))fail('CPU threshold must be within 0..100');
                return typeof v==='boolean'?Number(v):v;
            });
            if(!database)fail('Fixture execution requires a backend database');
            const columns=checked.columns.map(c=>({...c}));
            if(checked.viewport){
                const {limit=10,offset=0}=viewport??{};
                if(!Number.isSafeInteger(limit)||limit<1||limit>MAX_RESULT_ROWS||!Number.isSafeInteger(offset)||offset<0)fail('Invalid fixture viewport');
                const rows=database.query(checked.sql+' LIMIT ? OFFSET ?',[...bindings,limit,offset]);
                const total=includeTotal?Number(database.query(`SELECT COUNT(*) AS n FROM (${checked.sql})`,bindings)[0].n):undefined;
                return {rows,columns,max_rows:checked.max_rows,total};
            }
            return {rows:database.query(checked.sql,bindings),columns,max_rows:checked.max_rows};
        }
    };
    return {model,stats};
}

// Test doubles implement the same batch port as the model bridge.
export function fixtureProgram(this:{compileSurface:SurfaceCheck},program:Parameters<NonNullable<ModelPort['compileProgram']>>[0]){
    return new Map(program.queries.map(({name})=>[name,this.compileSurface!]));
}
