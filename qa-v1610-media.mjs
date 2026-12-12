import assert from 'node:assert/strict';
import {validateUpload,installMediaSend} from './wayforward-media-send.js';
import {captureMedia} from './wayforward-phase4d.js';
const payload={mobile:'919999999999',filename:'sample.pdf',data:Buffer.from('%PDF-1.4\nTest attachment').toString('base64'),caption:'Test file'};
Object.assign(process.env,{WHATSAPP_MODE:'test',WHATSAPP_TEST_RECIPIENTS:payload.mobile,WHATSAPP_PHONE_NUMBER_ID:'1234',WHATSAPP_ACCESS_TOKEN:'mock-only-token',WHATSAPP_GRAPH_VERSION:'v25.0',WF_MEDIA_MAX_MB:'5',WF_MEDIA_TOTAL_MB:'100'});
assert.equal(validateUpload(payload).type,'document');
assert.equal(validateUpload({...payload,filename:'sample.png',data:Buffer.from([137,80,78,71,13,10,26,10]).toString('base64')}).type,'image');
assert.throws(()=>validateUpload({...payload,filename:'bad.exe'}),/Unsupported/);
assert.throws(()=>validateUpload({...payload,data:'AAAA'}),/contents/);
assert.throws(()=>validateUpload({...payload,data:'invalid'}),/Invalid/);
assert.throws(()=>validateUpload({...payload,data:Buffer.alloc(5*1024*1024+1).toString('base64')}),/limit|exceeds/);
assert.throws(()=>validateUpload({...payload,filename:'sound.mp3'}),/caption/);
assert.throws(()=>validateUpload({...payload,caption:'x'.repeat(1025)}),/caption/);
console.log('PASS file validation: PDF, PNG, unsupported extension, invalid content, invalid base64, size, audio caption, caption limit');
let mode='ok',queries=[],requests=[],handler;
const db={async query(sql,args=[]){queries.push({sql,args});if(sql.includes('SUM(byte_size)'))return [[{used:mode==='quota'?100*1024*1024:0}]];return [[]];},async execute(sql,args=[]){assert.equal((sql.match(/\?/g)||[]).length,args.length);queries.push({sql,args});if(sql.includes('SELECT master_id FROM'))return [[{master_id:1}]];if(sql.includes('COUNT(*) n'))return [[{n:mode==='partner'?1:0}]];if(sql.includes('SELECT opted_in FROM wf_template_consent'))return [mode==='noConsent'?[]:[{opted_in:mode==='revoked'?0:mode==='withdrawAfterUpload'&&requests.length?0:1}]];if(sql.includes('MAX(created_at)'))return [[{last_at:mode==='expired'?new Date(Date.now()-24*3600000):new Date()}]];if(sql.includes('SELECT t.id'))return [mode==='unassigned'?[]:[{id:1}]];return [{insertId:42,affectedRows:1}];},async getConnection(){return {...db,async beginTransaction(){},async commit(){},async rollback(){},release(){}};}};
const app={post(path,...f){assert.equal(path,'/api/wayforward/phase3/4d/send');handler=f.at(-1);}};installMediaSend(app,db,()=>{},()=>{},()=>{});
globalThis.fetch=async(url,init)=>{requests.push({url,init});if(url.endsWith('/media')){assert(init.body instanceof FormData);assert.equal(init.body.get('messaging_product'),'whatsapp');assert.equal(init.body.get('file').name,'sample.pdf');assert.equal(init.body.get('type'),'application/pdf');return new Response(JSON.stringify(mode==='uploadRejected'?{error:{message:'mock upload rejection'}}:{id:'12345'}),{status:mode==='uploadRejected'?400:200});}const b=JSON.parse(init.body);assert.equal(b.type,'document');assert.equal(b.document.id,'12345');assert.equal(b.document.filename,'sample.pdf');assert.equal(b.document.caption,'Test file');assert.equal(b.to,payload.mobile);return new Response(JSON.stringify(mode==='sendRejected'?{error:{message:'mock send rejection'}}:{messages:[{id:'wamid.mock'}]}),{status:mode==='sendRejected'?400:200});};
async function run(body=payload,role='ADMIN'){const res={code:200,status(n){this.code=n;return this},json(x){this.body=x;return this}};await handler({body,wfUser:{role,id:7,displayName:'Mock staff'}},res);return res;}
assert.equal((await run()).body.ok,true);assert.equal(requests.length,2);assert(queries.some(q=>q.sql.includes('INSERT INTO whatsapp_messages')));assert(queries.some(q=>q.sql.includes('INSERT INTO wf_media4d')&&q.args.some(Buffer.isBuffer)));assert(queries.some(q=>q.sql.includes('wf_media_audit4d')));assert(queries.some(q=>q.sql.includes('wf_reply_audit')));
for(const [m,c] of [['partner',403],['expired',409],['quota',409],['uploadRejected',502],['sendRejected',502]]){mode=m;requests=[];const res=await run();assert.equal(res.code,c,m);if(['partner','expired','quota'].includes(m))assert.equal(requests.length,0);}
mode='unassigned';requests=[];assert.equal((await run(payload,'EMPLOYEE')).code,403);assert.equal(requests.length,0);
mode='ok';assert.equal((await run({...payload,mobile:'918888888888'})).code,403);
queries=[];await captureMedia(db,{type:'document',id:'wamid.inbound',document:{id:'456',filename:'client.pdf',mime_type:'application/pdf'}},payload.mobile);assert(queries.some(q=>q.sql.includes('INSERT IGNORE INTO wf_media4d')&&q.args.includes('456')));
console.log('PASS mocked Meta upload/send, private storage, reply audit, allowlist, partner/employee scope, window, quota, Meta failures and inbound capture');

process.env.WHATSAPP_MODE='production';process.env.WHATSAPP_TEST_RECIPIENTS='';mode='ok';requests=[];assert.equal((await run()).body.ok,true);assert.equal(requests.length,2);
mode='noConsent';requests=[];assert.equal((await run()).code,200);assert.equal(requests.length,2);
for(const m of ['revoked']){mode=m;requests=[];assert.equal((await run()).code,403);assert.equal(requests.length,0);}
mode='withdrawAfterUpload';requests=[];assert.equal((await run()).code,403);assert.equal(requests.length,1);
console.log('PASS production attachment route: no test allowlist, missing consent allowed only for open service reply, revoked consent blocked, consent rechecked after upload');
