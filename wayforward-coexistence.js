import crypto from 'node:crypto';
import {ensure4D,queueMedia} from './wayforward-phase4d.js';
import {ensure4C} from './wayforward-phase4c.js';
const env=k=>String(process.env[k]||'').trim();
const fields=new Set(['history','smb_app_state_sync','smb_message_echoes','account_update']);
export const ddl=[`CREATE TABLE IF NOT EXISTS wf_wa_sync_events (event_hash CHAR(64) PRIMARY KEY, phone_id VARCHAR(32) NOT NULL, waba_id VARCHAR(32) NOT NULL, field_name VARCHAR(40) NOT NULL, payload JSON NOT NULL, received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY ix_sync_field(field_name,received_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`, `CREATE TABLE IF NOT EXISTS wf_wa_sync_messages (phone_id VARCHAR(32) NOT NULL, message_id VARCHAR(200) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, mobile VARCHAR(24) NOT NULL, direction VARCHAR(12) NOT NULL, source VARCHAR(16) NOT NULL, original_epoch BIGINT UNSIGNED NOT NULL, message_type VARCHAR(30) NOT NULL, payload JSON NOT NULL, PRIMARY KEY(phone_id,message_id), KEY ix_sync_mobile(mobile,original_epoch)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`, `CREATE TABLE IF NOT EXISTS wf_wa_sync_contacts (phone_id VARCHAR(32) NOT NULL,mobile VARCHAR(24) NOT NULL,action_name VARCHAR(16) NOT NULL, payload JSON NOT NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY(phone_id,mobile)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`];
let schema;
export function ensureCoexistence(pool){return schema ||= (async()=>{for(const sql of ddl)await pool.query(sql);})().catch(e=>{schema=null;throw e;});}
const mobile=v=>/^\+?\d{8,15}$/.test(String(v||''))?String(v).replace(/^\+/,''):null;
const arr=v=>Array.isArray(v)?v:[];
export function normalize(change){const v=change.value||{},messages=[],contacts=[];const add=(m,thread,source)=>{if(!m||typeof m!=='object')return;const peer=mobile(thread),from=mobile(m.from),to=mobile(m.to);const direction=source==='mobile'?'outbound':from===peer?'inbound':to===peer?'outbound':null;const ts=Number(m.timestamp);if(!peer||!direction||typeof m.id!=='string'||!m.id||m.id.length>200||!Number.isSafeInteger(ts)||ts<=0)return;messages.push({id:m.id,mobile:peer,direction,source,ts,type:String(m.type||'unknown').slice(0,30),payload:m});};
if(change.field==='history')for(const h of arr(v.history))for(const t of arr(h.threads))for(const m of arr(t.messages))add(m,t.id,'history');
if(change.field==='smb_message_echoes')for(const m of arr(v.message_echoes))add(m,m?.to,'mobile');
if(change.field==='smb_app_state_sync')for(const s of arr(v.state_sync)){const p=mobile(s.contact?.phone_number);if(s.type==='contact'&&p&&['add','remove'].includes(s.action))contacts.push({mobile:p,action:s.action,payload:s});}
return {messages,contacts};}
// Never log payloads, full phone numbers, message bodies or secrets.
const log=(field,outcome,details={})=>console.info('[WF COEXISTENCE]',{field,outcome,...details});
const eligible=m=>m.source==='mobile'&&m.direction==='outbound'&& !['edit','revoke','reaction'].includes(m.type)&&Number.isSafeInteger(m.ts)&&m.ts>=1000000000&&m.ts<=Math.floor(Date.now()/1000)+300;
const bodyOf=m=>{const p=m.payload||{};const text=p.text?.body||p.button?.text||p.interactive?.button_reply?.title||p.interactive?.list_reply?.title||p[m.type]?.caption||'';return typeof text==='string'?text.slice(0,16000):'';};
// Caller has initialized all schemas before starting the transaction. Duplicate IDs never overwrite existing CRM messages or their delivery state.
export async function projectMobileEcho(conn,m){
 if(!eligible(m))return 'unsupported';
 // FROM_UNIXTIME uses the same MySQL session time zone as existing NOW() timestamps.
 let inserted=false;try{await conn.execute(`INSERT INTO whatsapp_messages (wa_message_id,direction,mobile,message_type,body_text,delivery_status,created_at) VALUES (?,'outbound',?,?,?,'sent',FROM_UNIXTIME(?))`,[m.id,m.mobile,m.type,bodyOf(m)||null,m.ts]);inserted=true;}catch(e){if(e.code!=='ER_DUP_ENTRY')throw e;}
 const [[existing]]=await conn.execute('SELECT wa_message_id,direction,mobile FROM whatsapp_messages WHERE wa_message_id=? FOR UPDATE',[m.id]);
 if(existing?.wa_message_id!==m.id||existing.direction!=='outbound'||existing.mobile!==m.mobile)return 'conflict';
 // Only assign mobile attribution to a newly inserted row, never overwrite a CRM employee's audit.
 if(inserted)await conn.execute(`INSERT INTO wf_reply_audit(wa_message_id,mobile,staff_id,staff_name,username,source,created_at) VALUES (?,?,0,'WhatsApp Business mobile','mobile','MOBILE_APP',FROM_UNIXTIME(?)) ON DUPLICATE KEY UPDATE wa_message_id=wa_message_id`,[m.id,m.mobile,m.ts]);
 if(/^\d{1,100}$/.test(String(m.payload?.[m.type]?.id||'')))await queueMedia(conn,m.payload,m.mobile);
 return inserted?'inserted':'duplicate';
}
export async function captureCoexistence(pool,entry,change){
 const field=change?.field;if(!fields.has(field))return;
 if(env('WF_COEXISTENCE_CAPTURE')!=='true'){log(field,'capture_disabled');return;}
 const phone=env('WF_COEXISTENCE_PHONE_ID'),waba=env('WF_COEXISTENCE_WABA_ID');
 if(!/^\d+$/.test(phone)||!/^\d+$/.test(waba)){log(field,'configuration_missing');return;}
 if(String(entry.id)!==waba){log(field,'waba_mismatch');return;}
 const actual=String(change.value?.metadata?.phone_number_id||'');
 if(actual!==phone&&!(field==='account_update'&&!actual)){log(field,'phone_id_mismatch');return;}
 await ensureCoexistence(pool);if(field==='smb_message_echoes'){await ensure4C(pool);await ensure4D(pool);}
 const raw=JSON.stringify(change.value||{}),hash=crypto.createHash('sha256').update(JSON.stringify([waba,phone,field,raw])).digest('hex');
 const conn=await pool.getConnection();let counts={inserted:0,duplicate:0,unsupported:0,conflict:0};
 try{await conn.beginTransaction();const [r]=await conn.execute('INSERT IGNORE INTO wf_wa_sync_events(event_hash,phone_id,waba_id,field_name,payload) VALUES (?,?,?,?,?)',[hash,phone,waba,field,raw]);
 const n=normalize(change);
 for(const m of n.messages){await conn.execute('INSERT IGNORE INTO wf_wa_sync_messages(phone_id,message_id,mobile,direction,source,original_epoch,message_type,payload) VALUES (?,?,?,?,?,?,?,?)',[phone,m.id,m.mobile,m.direction,m.source,m.ts,m.type,JSON.stringify(m.payload)]);if(field==='smb_message_echoes')counts[await projectMobileEcho(conn,m)]++;}
 if(r.affectedRows)for(const c of n.contacts)await conn.execute('INSERT INTO wf_wa_sync_contacts(phone_id,mobile,action_name,payload) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE action_name=VALUES(action_name),payload=VALUES(payload)',[phone,c.mobile,c.action,JSON.stringify(c.payload)]);
 await conn.commit();log(field,'captured',{eventNew:!!r.affectedRows,normalized:n.messages.length,...counts});
 }catch(e){await conn.rollback();log(field,'storage_failed',{code:e.code||'UNKNOWN'});throw e;}finally{conn.release();}
}
// Explicit administrator-only replay; historical imports and contact mutations are not projected.
export async function replayMobileEchoes(pool,after=''){
 await ensureCoexistence(pool);await ensure4C(pool);await ensure4D(pool);
 const phone=env('WF_COEXISTENCE_PHONE_ID');if(env('WF_COEXISTENCE_CAPTURE')!=='true'||!/^\d+$/.test(phone))throw Error('Capture not configured');
 const [rows]=await pool.execute(`SELECT message_id,mobile,direction,source,original_epoch,message_type,payload FROM wf_wa_sync_messages WHERE phone_id=? AND source='mobile' AND direction='outbound' AND message_id>? ORDER BY message_id LIMIT 100`,[phone,after]);
 const counts={inserted:0,duplicate:0,unsupported:0,conflict:0};for(const row of rows){const conn=await pool.getConnection();try{const payload=typeof row.payload==='string'?JSON.parse(row.payload):row.payload;const m=normalize({field:'smb_message_echoes',value:{message_echoes:[payload]}}).messages[0];if(!m||m.id!==row.message_id||m.mobile!==row.mobile){counts.unsupported++;continue;}await conn.beginTransaction();counts[await projectMobileEcho(conn,m)]++;await conn.commit();}catch(e){await conn.rollback();throw e;}finally{conn.release();}}
 log('smb_message_echoes','replay_complete',counts);return {...counts,processed:rows.length,nextCursor:rows.length===100?rows.at(-1).message_id:null};
}
export function installCoexistence(app,pool,auth,postOrigin){app.post('/api/wayforward/coexistence/replay',postOrigin,auth,async(req,res)=>{if(req.wfUser?.role!=='ADMIN')return res.status(403).json({ok:false,message:'Admin access required.'});const after=req.body?.after??'';if(typeof after!=='string'||after.length>200)return res.status(400).json({ok:false,message:'Invalid cursor'});try{res.json({ok:true,...await replayMobileEchoes(pool,after)});}catch(e){console.error('[WF coexistence replay]',e.code||'UNKNOWN');res.status(500).json({ok:false,message:'Replay failed; retry safely.'});}});app.get('/api/wayforward/coexistence/status',auth,async(req,res)=>{if(req.wfUser?.role!=='ADMIN')return res.status(403).json({ok:false,message:'Admin access required.'});try{await ensureCoexistence(pool);const phone=env('WF_COEXISTENCE_PHONE_ID');const [events]=await pool.execute('SELECT field_name,COUNT(*) total,MAX(received_at) last_received FROM wf_wa_sync_events WHERE phone_id=? GROUP BY field_name',[phone]);const [messages]=await pool.execute('SELECT source,COUNT(*) total FROM wf_wa_sync_messages WHERE phone_id=? GROUP BY source',[phone]);const [contacts]=await pool.execute('SELECT action_name,COUNT(*) total FROM wf_wa_sync_contacts WHERE phone_id=? GROUP BY action_name',[phone]);res.json({ok:true,captureEnabled:env('WF_COEXISTENCE_CAPTURE')==='true',configured:!!(phone&&env('WF_COEXISTENCE_WABA_ID')),events,messages,contacts,mode:'staging-only'});}catch(e){console.error('[WF coexistence status]',e.code||'UNKNOWN');res.status(500).json({ok:false,message:'Could not load synchronization status.'});}});}
