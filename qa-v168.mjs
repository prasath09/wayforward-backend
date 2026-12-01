import assert from 'node:assert/strict';
import {installMainClients} from './wayforward-main-clients.js';
const routes=new Map(),calls=[];
const app={get:(p,...f)=>routes.set(p,f),post:()=>{}};
const pool={execute:async(sql,args)=>{calls.push({sql,args});return sql.includes('COUNT(*) total')?[[{total:26}]]:[[{id:1,client_name:'Alpha',pan:'TESTP0000A'}]]}};
installMainClients(app,pool,()=>{});
async function invoke(query,role='ADMIN'){const req={wfUser:role?{role}:null,query},res={code:200,status(c){this.code=c;return this},json(d){this.data=d;return this}};const f=routes.get('/api/wayforward/main/clients');let i=0;await (function next(){return f[i++]?.(req,res,next)})();return res;}
assert.equal((await invoke({size:'25',page:'2',q:'TESTP'})).code,200);assert.match(calls.at(-1).sql,/c\.pan.*ORDER BY c\.client_name ASC,c\.id ASC LIMIT 25 OFFSET 25/);assert.equal(calls.at(-1).args.length,5);assert(calls.at(-1).args.every(v=>v==='%TESTP%'));assert.equal((await invoke({sort:'desc'})).code,200);assert.match(calls.at(-1).sql,/DESC,c\.id ASC LIMIT 50 OFFSET 0/);assert.equal((await invoke({size:'1000'})).code,400);assert.equal((await invoke({sort:'DROP TABLE'})).code,400);assert.equal((await invoke({},'EMPLOYEE')).code,403);assert.equal((await invoke({},null)).code,401);console.log('PASS client list API mock: PAN search, database sorting, stable paging, legacy 50 default, validation and admin permissions');
