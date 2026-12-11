export type SqlRow=Record<string,unknown>;
export interface DatabasePort {
 query(sql:string,parameters:readonly unknown[]):SqlRow[];
 registerFunction(name:string,options:{deterministic:boolean;varargs?:boolean},fn:(...args:any[])=>any):void;
}

export function registerSqliteRegexp(db:Pick<DatabasePort,'registerFunction'>){
 const patterns=new Map<string,RegExp>();
 db.registerFunction('regexp',{deterministic:true},(pattern:any,input:any)=>{
  if(pattern===null||input===null)return null;
  let regex=patterns.get(String(pattern));if(!regex){regex=new RegExp(String(pattern));patterns.set(String(pattern),regex);}
  return Number(regex.test(String(input)));
 });
}
