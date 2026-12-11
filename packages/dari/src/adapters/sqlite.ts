import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import type {DatabasePort} from '@local/dari-core';

export function sqlite(db:DatabaseSync):DatabasePort {
 return {
  query(sql,parameters){return db.prepare(sql).all(...parameters as SQLInputValue[]);},
  registerFunction(name,options,fn){db.function(name,options,fn);}
 };
}
