import {metaMessageFetch,traceFullWebhook,traceFullScreen} from './wayforward-meta-full-trace.js';
import {traceScreen} from './wayforward-message-trace.js';
import {messagingMode,isTest,messagingEnabled,recipientAllowed,recipientError,windowOpen,serviceReplyAllowed} from './wayforward-messaging-mode.js';
import {ensureReadReconciliation,unread,readColumns,historyRead} from './wayforward-read-reconciliation.js';
import {installCoexistence} from './wayforward-coexistence.js';
import {installMediaSend} from './wayforward-media-send.js';
import {consentVersion} from './wayforward-shared-client.js';
import {CRM_VERSION} from './wayforward-version.js';
import {installMainAutomation} from './wayforward-main-automation.js';
import {installMainReports} from "./wayforward-main-reports.js";
import {installMainFinance} from "./wayforward-main-finance.js";
import {installMainPerformance} from "./wayforward-main-performance.js";
import {installMainHR} from "./wayforward-main-hr.js";
import {installMainComplianceAutomation} from "./wayforward-main-compliance-automation.js";
import {communicationScope} from "./wayforward-communication-policy.js";
import {installMainOperations} from './wayforward-main-operations.js';
import {installMainControls} from './wayforward-main-controls.js';
import {installMainCompliance} from "./wayforward-main-compliance.js";
import {installMainCommunications} from "./wayforward-main-communications.js";
import {installMainPlanner} from "./wayforward-main-planner.js";
import {installMainDocuments} from "./wayforward-main-documents.js";
import {installMainWorkflows} from "./wayforward-main-workflows.js";
import {installMainCycles} from './wayforward-main-cycles.js';
import { installMainSubscriptions } from "./wayforward-main-subscriptions.js";
import { installMainClients } from './wayforward-main-clients.js';
import { installMainMasters } from './wayforward-main-masters.js';
import {install4D,ensure4D} from './wayforward-phase4d.js';
import {ensure4C,recordReply,install4C} from './wayforward-phase4c.js';
import {jobStage} from './wayforward-job-state.js';
import { installWayforwardBilling } from './wayforward-billing.js';
import { installWayforwardUnifiedJobs } from './wayforward-unified-jobs.js';
import { installWayforwardMaster } from './wayforward-master.js';
import { installWayforwardPhase3F, ensurePhase3F } from './wayforward-phase3f.js';
import {installWayforwardPhase3, authenticateStaff, ensurePhase3} from './wayforward-phase3.js';
import { installWayforwardResponseMonitor } from './wayforward-response-monitor.js';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root=path.dirname(fileURLToPath(import.meta.url));
const env=n=>String(process.env[n]||'').trim();
const digits=s=>String(s??'').replace(/\D/g,'');
const eq=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y);};
const MAX_MS=8*60*60*1000;
const sessions=new Map(),attempts=new Map();
let schemaPromise;
const okMobile=m=>/^\d{8,15}$/.test(m);

async function ensureSchema(pool){
 if(!schemaPromise)schemaPromise=(async()=>{
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_clients (
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL PRIMARY KEY,
   client_name VARCHAR(160) NOT NULL DEFAULT '', service VARCHAR(80) NOT NULL DEFAULT '',
   assigned_to VARCHAR(100) NOT NULL DEFAULT '', stage VARCHAR(32) NOT NULL DEFAULT 'ENQUIRY',
   conversation_state VARCHAR(12) NOT NULL DEFAULT 'OPEN', last_read_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
   next_followup DATE NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
   KEY idx_wf_stage(stage),KEY idx_wf_followup(next_followup),KEY idx_wf_assigned(assigned_to)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_internal_notes (
   id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
   note_text TEXT NOT NULL, author VARCHAR(100) NOT NULL DEFAULT 'Staff',
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   KEY idx_wf_note_mobile(mobile,id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
 })().catch(e=>{schemaPromise=null;throw e;});
 return schemaPromise;
}

// Phase 2: clients can have multiple independently tracked cases and follow-up tasks.
let phase2Promise;
async function ensurePhase2(pool){
 await ensureSchema(pool);
 if(!phase2Promise)phase2Promise=(async()=>{
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_cases (
   id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
   title VARCHAR(180) NOT NULL,
   service VARCHAR(80) NOT NULL,
   reference_no VARCHAR(120) NOT NULL DEFAULT '',
   assigned_to VARCHAR(100) NOT NULL DEFAULT '',
   stage VARCHAR(32) NOT NULL DEFAULT 'ENQUIRY',
   next_action VARCHAR(500) NOT NULL DEFAULT '',
   followup_date DATE NULL,
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
   KEY idx_wfc_mobile (mobile), KEY idx_wfc_staff (assigned_to),
   KEY idx_wfc_followup (followup_date), KEY idx_wfc_stage (stage)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_tasks (
   id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
   case_id BIGINT UNSIGNED NOT NULL,
   task_text VARCHAR(500) NOT NULL,
   assigned_to VARCHAR(100) NOT NULL DEFAULT '',
   due_date DATE NULL,
   status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
   completed_at DATETIME NULL,
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
   KEY idx_wft_case (case_id), KEY idx_wft_due (due_date), KEY idx_wft_staff (assigned_to),
   KEY idx_wft_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
 })().catch(e=>{phase2Promise=null;throw e;});
 return phase2Promise;
}
const taskStatuses=['PENDING','IN_PROGRESS','COMPLETED','CANCELLED'];
const exactDay=d=>{if(!d)return true;if(!/^\d{4}-\d{2}-\d{2}$/.test(d))return false;const x=new Date(d+'T00:00:00Z');return !Number.isNaN(x.getTime())&&x.toISOString().slice(0,10)===d;};
const positiveId=x=>Number.isSafeInteger(Number(x))&&Number(x)>0?Number(x):null;
const cookie=req=>Object.fromEntries(String(req.headers.cookie||'').split(';').map(c=>{const p=c.indexOf('=');return p<0?['','']:[c.slice(0,p).trim(),c.slice(p+1).trim()];}));
const session=req=>{const token=cookie(req).wfcrm_session;if(!token||!/^[0-9a-f]{64}$/.test(token))return null;const key=crypto.createHash('sha256').update(token).digest('hex');const s=sessions.get(key);if(!s)return null;if(s.until<Date.now()){sessions.delete(key);return null;}return s;};
const auth=(req,res,next)=>{const u=session(req);if(!u)return res.status(401).json({ok:false,message:'Please sign in to Wayforward CRM.'});req.wfUser=u;next();};
const sameOrigin=req=>{const origin=req.get('origin');if(!origin)return false;try{const o=new URL(origin);const allowed=env('WAYFORWARD_FRONTEND_ORIGIN');const host=req.get('host');return o.protocol==='https:' && (origin===allowed || origin===env('MAIN_CRM_FRONTEND_ORIGIN') || o.host===host);}catch{return false;}};
const postOrigin=(req,res,next)=>sameOrigin(req)?next():res.status(403).json({ok:false,message:'Invalid request origin.'});
const testOnly=(req,res,next)=>messagingEnabled()?next():res.status(403).json({ok:false,message:'Set WHATSAPP_MODE to test or production.'});
const error=(res,e,label)=>{console.error('[Wayforward CRM]',label,e?.message);res.status(500).json({ok:false,message:label});};
const serve=(res,file,type)=>fs.readFile(path.join(root,file)).then(data=>res.set('Cache-Control','no-store').type(type).send(data)).catch(()=>res.sendStatus(404));
const services=['GST','Income Tax','TDS','ROC / MCA','DSC','FSSAI','MSME','Audit','Accounting','Other'];
const stages=['ENQUIRY','DOCUMENTS_PENDING','IN_PROGRESS','FILED','QUERY_RAISED','APPROVED','REJECTED','COMPLETED'];
const fixed=v=>String(v??'').trim();
const limit=(v,max)=>fixed(v).slice(0,max);
const validDate=d=>!d||/^\d{4}-\d{2}-\d{2}$/.test(d);



// Phase 2C/2D: document CHECKLIST METADATA only; files are never uploaded or exposed.
let phase2cdSetup;
async function ensurePhase2CD(pool){
 await ensurePhase2(pool);
 if(!phase2cdSetup)phase2cdSetup=(async()=>{
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_documents (
   id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
   case_id BIGINT UNSIGNED NOT NULL,
   title VARCHAR(200) NOT NULL,
   assigned_to VARCHAR(100) NOT NULL DEFAULT '',
   due_date DATE NULL,
   received_date DATE NULL,
   status VARCHAR(20) NOT NULL DEFAULT 'REQUESTED',
   remarks VARCHAR(500) NOT NULL DEFAULT '',
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
   KEY idx_wfd_case(case_id), KEY idx_wfd_due(due_date), KEY idx_wfd_status(status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_document_history (
   id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
   document_id BIGINT UNSIGNED NOT NULL,
   before_status VARCHAR(20) NULL,
   after_status VARCHAR(20) NOT NULL,
   changed_by VARCHAR(100) NOT NULL,
   changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   KEY idx_wfdh_document(document_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_template_consent (
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL PRIMARY KEY,
   opted_in TINYINT(1) NOT NULL DEFAULT 0,
   purpose VARCHAR(150) NOT NULL DEFAULT 'service_updates',
   recorded_by VARCHAR(100) NOT NULL DEFAULT 'Staff',
   updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_template_sends (
   id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
   template_name VARCHAR(120) NOT NULL,
   language_code VARCHAR(20) NOT NULL,
   parameter_json TEXT NULL,
   meta_message_id VARCHAR(200) NULL,
   send_status VARCHAR(24) NOT NULL,
   error_message VARCHAR(500) NULL,
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   KEY idx_wfts_mobile(mobile,created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
 })().catch(e=>{phase2cdSetup=null;throw e;});
 return phase2cdSetup;
}
const documentStatuses=['REQUESTED','RECEIVED','VERIFIED','WAIVED'];
function metaConfig(){
 const id=env('WAYFORWARD_WABA_ID')||env('WHATSAPP_WABA_ID');
 const token=env('WHATSAPP_ACCESS_TOKEN');
 const version=env('WHATSAPP_GRAPH_VERSION')||'v25.0';
 if(!/^\d+$/.test(id)||!token||!/^v\d+\.\d+$/.test(version))throw new Error('Configure WAYFORWARD_WABA_ID plus the existing WhatsApp credentials.');
 return {id,token,version};
}
async function approvedTemplates(){
 const {id,token,version}=metaConfig();
 let url=`https://graph.facebook.com/${version}/${id}/message_templates?fields=name,language,status,category,components&limit=100`;
 const results=[];
 for(let page=0;page<5&&url;page++){
  const r=await fetch(url,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(15000)});
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error('Could not read Meta templates: '+String(data?.error?.message||r.status).slice(0,180));
  for(const t of data.data||[]){
   if(t.status!=='APPROVED')continue;
   const body=(t.components||[]).find(c=>c.type==='BODY');
   if(!body||typeof body.text!=='string')continue;
   // Only text-body templates supported; exclude dynamic headers and buttons to prevent sending malformed templates.
   if((t.components||[]).some(c=>c.type==='BUTTONS'||(c.type==='HEADER'&&c.format!=='TEXT')))continue;
   const header=(t.components||[]).find(c=>c.type==='HEADER');
   if(header&&/\{\{/.test(header.text||''))continue;
   const vars=[...body.text.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map(x=>Number(x[1]));
   const count=Math.max(0,...vars);
   if(count>8||vars.some(x=>x<1)||[...new Set(vars)].length!==count)continue;
   // Reject named parameters: this implementation supports only {{1}}, {{2}} positional values.
   if(/\{\{[^}]*\}\}/.test(body.text.replace(/\{\{\s*\d+\s*\}\}/g,'')))continue;
   results.push({name:t.name,language:t.language,category:t.category,body:body.text,parameterCount:count});
  }
  const next=data.paging?.next||null;
  url=next&&next.startsWith(`https://graph.facebook.com/${version}/`)?next:null;
 }
 return results;
}

export function installWayforwardCRM(app,pool){
 const base='/api/wayforward';
 // Phase 3: server-side role gates apply to ALL Phase 2 routes, including 2C/2D/2E.
 app.use(base,async(req,res,next)=>{
  const url=req.path;
  const u=session(req);
  if(u?.id>0){
   try{const [[active]]=await pool.execute('SELECT active,role,token_version FROM wf_staff WHERE id=?',[u.id]);
    if(!active?.active||active.role!==u.role||Number(active.token_version)!==u.tokenVersion)return res.status(401).json({ok:false,message:'Staff session expired. Please sign in again.'});
   }catch(e){return error(res,e,'Could not verify staff session.');}
  }
  if(u)req.wfUser=u;
  if(!u || u.role==='ADMIN')return next();
  // Staff share the chat list and history, but cannot edit client/master/admin settings.
  if(req.method==='GET')return next();
  const employeeAllowed=new Set(['/read','/note','/reply','/response-monitor/action','/logout']);
  const teamAllowed=new Set([...employeeAllowed]);
  if(url.startsWith('/main/hr/'))return next(); // HR endpoints enforce individual permissions.
  if(url.startsWith('/phase3/'))return next(); // Each Phase 3 route validates permissions separately.
  if((u.role==='EMPLOYEE'?employeeAllowed:teamAllowed).has(url))return next();
  return res.status(403).json({ok:false,message:'This action requires Admin access.'});
 });
 installCoexistence(app,pool,auth,postOrigin);
 installMainMasters(app,pool,postOrigin);
 installMainClients(app,pool,postOrigin);
 installMainSubscriptions(app,pool,postOrigin);
 installMainCycles(app,pool,postOrigin);
 installMainWorkflows(app,pool,postOrigin);
 installMainControls(app,pool,postOrigin);
 installMainDocuments(app,pool,postOrigin);
 installMainPlanner(app,pool,postOrigin);
 installMainOperations(app,pool,postOrigin);
 installMainCommunications(app,pool,testOnly);
 installMainCompliance(app,pool,postOrigin);
 installMainComplianceAutomation(app,pool,postOrigin);
 installMainHR(app,pool,postOrigin);
 installMainPerformance(app,pool);
 installMainReports(app,pool);
 installMainAutomation(app,pool,postOrigin);
 installMainFinance(app,pool,postOrigin,testOnly);
 app.get(base+'/inbox/hr-attendance.js',(_req,res)=>serve(res,'wayforward-hr-attendance-client.js','application/javascript'));
 installWayforwardBilling(app,pool,auth,postOrigin,testOnly,async()=>{await ensurePhase2CD(pool);await ensurePhase3(pool);},approvedTemplates);
 installWayforwardPhase3(app,pool,postOrigin);
 installWayforwardPhase3F(app,pool,postOrigin);
 installWayforwardMaster(app,pool,postOrigin);
 installWayforwardUnifiedJobs(app,pool,postOrigin);
 installWayforwardResponseMonitor(app,pool,auth,postOrigin,testOnly);
 install4C(app,pool,auth,postOrigin,testOnly);
 installMediaSend(app,pool,auth,postOrigin,testOnly);
 install4D(app,pool,auth,postOrigin,testOnly,async()=>{await ensurePhase2CD(pool);await ensurePhase3(pool);});
 app.get(base+'/inbox/phase4d.js',(_req,res)=>serve(res,'wayforward-phase4d-client.js','application/javascript'));
 app.get(base+'/inbox/notification-inbox.js',(_req,res)=>serve(res,'notification-inbox.js','application/javascript'));
 app.get(base+'/inbox/notification-inbox.css',(_req,res)=>serve(res,'notification-inbox.css','text/css'));
 app.get(base+'/inbox/phase4c.js',(_req,res)=>serve(res,'wayforward-phase4c-client.js','application/javascript'));
 app.get(base+'/inbox',(_req,res)=>serve(res,'wayforward-inbox.html','html'));
 app.get(base+'/inbox/collections.js',(_req,res)=>serve(res,'wayforward-collections-ui.js','application/javascript'));
 app.get(base+'/inbox/media-monitor.js',(_req,res)=>serve(res,'wayforward-media-monitor.js','application/javascript'));
 app.get(base+'/inbox/billing.js',(_req,res)=>serve(res,'wayforward-billing-client.js','application/javascript'));
 app.get(base+'/inbox/client.js',(_req,res)=>serve(res,'wayforward-inbox-client.js','application/javascript'));
 app.get(base+'/inbox/phase3.js',(_req,res)=>serve(res,'wayforward-phase3-client.js','application/javascript'));
 app.get(base+'/inbox/phase3f.js',(_req,res)=>serve(res,'wayforward-phase3f-client.js','application/javascript'));
 app.get(base+'/inbox/master.js',(_req,res)=>serve(res,'wayforward-master-client.js','application/javascript'));
 app.get(base+'/inbox/unified-jobs.js',(_req,res)=>serve(res,'wayforward-unified-jobs-client.js','application/javascript'));
 app.get(base+'/dashboard',(_req,res)=>serve(res,'wayforward-dashboard.html','html'));
 app.get(base+'/dashboard/client.js',(_req,res)=>serve(res,'wayforward-dashboard-client.js','application/javascript'));

 app.get(base+'/session',(req,res)=>{const u=session(req);res.json({ok:true,version:CRM_VERSION,authenticated:!!u,user:u?{id:u.id,username:u.username,displayName:u.displayName,role:u.role}:null,testMode:isTest(),messagingMode:messagingMode(),services,stages});});
 app.post(base+'/login',postOrigin,async(req,res)=>{
  const ip=String(req.ip||'unknown');const loginName=limit(req.body?.username||'',40).toLowerCase();const at=attempts.get(ip+'|'+loginName);
  if(at&&at.until>Date.now())return res.status(429).json({ok:false,message:'Too many attempts; try later.'});
  const password=String(req.body?.password||'');let user=null;
  try{
   if(loginName){user=await authenticateStaff(pool,loginName,password);}
   else{const key=env('WAYFORWARD_ADMIN_KEY');if(key.length<32)return res.status(503).json({ok:false,message:'Set WAYFORWARD_ADMIN_KEY in Secrets.'});
    if(eq(key,password))user={id:0,username:'admin-key',displayName:'Admin',role:'ADMIN'};}
  }catch(e){return error(res,e,'Staff authentication failed.');}
  if(!user){const previous=at&&Date.now()-at.start<900000?at:{count:0,start:Date.now()};const count=previous.count+1;
   attempts.set(ip+'|'+loginName,{count,start:previous.start,until:count>=5?Date.now()+900000:0});
   return res.status(401).json({ok:false,message:'Invalid username or password.'});}
  attempts.delete(ip+'|'+loginName);
  const raw=crypto.randomBytes(32).toString('hex');sessions.set(crypto.createHash('sha256').update(raw).digest('hex'),{...user,until:Date.now()+MAX_MS});
  for(const [k,v] of sessions)if(v.until<Date.now())sessions.delete(k);
  res.set('Set-Cookie',`wfcrm_session=${raw}; Path=/api/wayforward; HttpOnly; Secure; SameSite=None; Max-Age=${MAX_MS/1000}`);
  res.json({ok:true,user});
 });
 app.post(base+'/logout',postOrigin,auth,(req,res)=>{
  const raw=cookie(req).wfcrm_session;if(raw)sessions.delete(crypto.createHash('sha256').update(raw).digest('hex'));
  res.set('Set-Cookie','wfcrm_session=; Path=/api/wayforward; HttpOnly; Secure; SameSite=None; Max-Age=0');res.json({ok:true});
 });
 app.get(base+'/conversations',auth,testOnly,async(req,res)=>{
  try{
   await ensureSchema(pool);
   await ensurePhase3F(pool);await ensureReadReconciliation(pool);
   // Use the actual latest message by timestamp, not the most recently inserted row.
   const [rows]=await pool.query(`SELECT m.mobile,
    (SELECT x.id FROM whatsapp_messages x WHERE x.mobile=m.mobile ORDER BY x.created_at DESC,x.id DESC LIMIT 1) latest_id,MAX(m.created_at) last_at,
    (SELECT x.body_text FROM whatsapp_messages x WHERE x.mobile=m.mobile ORDER BY x.created_at DESC,x.id DESC LIMIT 1) last_text,
    (SELECT x.direction FROM whatsapp_messages x WHERE x.mobile=m.mobile ORDER BY x.created_at DESC,x.id DESC LIMIT 1) last_direction,
    (SELECT x.wa_message_id FROM whatsapp_messages x WHERE x.mobile=m.mobile ORDER BY x.created_at DESC,x.id DESC LIMIT 1) last_wa_message_id,
    (SELECT CASE WHEN x.direction='inbound' AND ${historyRead('x')} THEN 'READ' ELSE 'UNKNOWN' END FROM whatsapp_messages x WHERE x.mobile=m.mobile ORDER BY x.created_at DESC,x.id DESC LIMIT 1) last_meta_history_read_status,
    'UNKNOWN' last_mobile_read_status,
    (SELECT x.delivery_status FROM whatsapp_messages x WHERE x.mobile=m.mobile ORDER BY x.created_at DESC,x.id DESC LIMIT 1) last_delivery_status,
    COALESCE(w.client_name,'') client_name,COALESCE(w.service,'') service,
    COALESCE(w.assigned_to,'') assigned_to,COALESCE(w.stage,'ENQUIRY') stage,
    COALESCE(w.conversation_state,'OPEN') conversation_state,
    w.next_followup, SUM(CASE WHEN ${unread('m','w')} THEN 1 ELSE 0 END) unread
    FROM whatsapp_messages m LEFT JOIN wf_clients w ON w.mobile=m.mobile
    GROUP BY m.mobile,w.client_name,w.service,w.assigned_to,w.stage,w.conversation_state,w.next_followup,w.last_read_id
    ORDER BY last_at DESC,latest_id DESC LIMIT 200`);
   try { traceFullScreen('INBOX_REFRESH',rows); traceScreen('INBOX_REFRESH',rows); } catch { console.warn('[WF MSG TRACE] inbox_trace_failed'); }
   res.json({ok:true,rows});
  }catch(e){error(res,e,'Could not list Wayforward conversations.');}
 });
 app.get(base+'/thread/:mobile',auth,testOnly,async(req,res)=>{
  const mobile=digits(req.params.mobile);if(!okMobile(mobile))return res.status(400).json({ok:false,message:'Invalid mobile.'});
  try{await ensureSchema(pool);
   await ensure4D(pool);await ensure4C(pool);await ensurePhase3F(pool);await ensureReadReconciliation(pool);
   const [rows]=await pool.execute(`SELECT ${readColumns('m','w')},m.id,m.direction,m.mobile,m.message_type,m.body_text,m.delivery_status,m.created_at,a.source message_source,f.id media_id,f.filename media_filename,f.mime media_mime,f.status media_status,f.byte_size media_byte_size,f.error_detail media_error_detail,f.attempts media_attempts FROM whatsapp_messages m LEFT JOIN wf_clients w ON w.mobile=m.mobile LEFT JOIN wf_reply_audit a ON a.wa_message_id=m.wa_message_id COLLATE utf8mb4_bin AND a.mobile=m.mobile LEFT JOIN wf_media4d f ON f.wa_message_id=m.wa_message_id COLLATE utf8mb4_bin WHERE m.mobile=? ORDER BY m.created_at DESC,m.id DESC LIMIT 150`,[mobile]);
   const [notes]=await pool.execute('SELECT id,note_text,author,created_at FROM wf_internal_notes WHERE mobile=? ORDER BY id DESC LIMIT 50',[mobile]);
   const [[client]]=await pool.execute('SELECT * FROM wf_clients WHERE mobile=?',[mobile]);
   const [[last]]=await pool.execute("SELECT MAX(created_at) last_at FROM whatsapp_messages WHERE mobile=? AND direction='inbound'",[mobile]);
   try { traceFullScreen('THREAD_REFRESH',rows.slice().reverse()); traceScreen('THREAD_REFRESH',rows.slice().reverse()); } catch { console.warn('[WF MSG TRACE] thread_trace_failed'); }
   res.json({ok:true,rows:rows.reverse(),notes:notes.reverse(),client:client||null,canReply:windowOpen(last?.last_at)});
  }catch(e){error(res,e,'Could not load Wayforward conversation.');}
 });
 app.post(base+'/read',postOrigin,auth,testOnly,async(req,res)=>{
  const mobile=digits(req.body?.mobile);if(!okMobile(mobile))return res.status(400).json({ok:false,message:'Invalid mobile.'});
  try{await ensureSchema(pool);await pool.execute(`INSERT INTO wf_clients(mobile,last_read_id) VALUES (?,(SELECT COALESCE(MAX(id),0) FROM whatsapp_messages WHERE mobile=?)) ON DUPLICATE KEY UPDATE last_read_id=GREATEST(last_read_id,VALUES(last_read_id))`,[mobile,mobile]);res.json({ok:true});}
  catch(e){error(res,e,'Could not mark conversation as read.');}
 });
 app.post(base+'/client',postOrigin,auth,testOnly,async(req,res)=>{
  const x=req.body||{},mobile=digits(x.mobile),name=limit(x.name,160),service=limit(x.service,80),staff=limit(x.assignedTo,100),stage=fixed(x.stage).toUpperCase(),state=fixed(x.state).toUpperCase(),date=fixed(x.followupDate);
  if(!okMobile(mobile)||!name||!services.includes(service)||!stages.includes(stage)||!['OPEN','CLOSED'].includes(state)||!validDate(date))return res.status(400).json({ok:false,message:'Check client name, mobile, service, stage and date.'});
  try{await ensureSchema(pool);await pool.execute(`INSERT INTO wf_clients(mobile,client_name,service,assigned_to,stage,conversation_state,next_followup) VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE client_name=COALESCE((SELECT c.client_name FROM wf_master_clients c JOIN wf_master_contacts n ON n.master_id=c.id WHERE n.mobile=?),VALUES(client_name)),service=VALUES(service),assigned_to=VALUES(assigned_to),stage=VALUES(stage),conversation_state=VALUES(conversation_state),next_followup=VALUES(next_followup)`,[mobile,name,service,staff,stage,state,date||null,mobile]);res.json({ok:true});}
  catch(e){error(res,e,'Could not save client.');}
 });
 app.post(base+'/note',postOrigin,auth,testOnly,async(req,res)=>{
  const mobile=digits(req.body?.mobile),body=fixed(req.body?.text),author=limit(req.wfUser?.displayName||req.wfUser?.username||'Staff',100);
  if(!okMobile(mobile)||!body||body.length>4000)return res.status(400).json({ok:false,message:'Enter a note (1–4000 characters).'});
  try{await ensureSchema(pool);await pool.execute('INSERT INTO wf_internal_notes(mobile,note_text,author) VALUES (?,?,?)',[mobile,body,author]);res.json({ok:true});}
  catch(e){error(res,e,'Could not save internal note.');}
 });

 // Separate customer register: includes clients without any WhatsApp conversation.
 app.get(base+'/clients',auth,testOnly,async(req,res)=>{
  try{await ensurePhase2(pool);
   const [rows]=await pool.query(`SELECT c.mobile,c.client_name,c.service,c.assigned_to,c.stage,c.conversation_state,c.next_followup,c.updated_at,
     (SELECT COUNT(*) FROM wf_cases k WHERE k.mobile=c.mobile) AS case_count
     FROM wf_clients c ORDER BY c.updated_at DESC LIMIT 1000`);
   res.json({ok:true,rows});
  }catch(e){error(res,e,'Could not load client master.');}
 });
 app.get(base+'/dashboard-data',auth,testOnly,async(req,res)=>{
  try{await ensurePhase2(pool);
   await ensurePhase3(pool);
   const [cases]=await pool.query(`SELECT c.*,${jobStage('c')} workflow_stage,EXISTS (SELECT 1 FROM wf_tasks jt JOIN wf_task_workflow jw ON jw.task_id=jt.id WHERE jt.case_id=c.id) workflow_linked,COALESCE(w.client_name,'') client_name,
     (SELECT COUNT(*) FROM wf_tasks t WHERE t.case_id=c.id AND t.status NOT IN ('COMPLETED','CANCELLED')) pending_tasks
     FROM wf_cases c LEFT JOIN wf_clients w ON w.mobile=c.mobile WHERE c.mobile<>'' ORDER BY c.id DESC LIMIT 1500`);
   const [tasks]=await pool.query(`SELECT t.*,tw.current_status,c.mobile,c.title case_title,c.service,COALESCE(w.client_name,'') client_name
     FROM wf_tasks t JOIN wf_cases c ON c.id=t.case_id
     LEFT JOIN wf_task_workflow tw ON tw.task_id=t.id LEFT JOIN wf_clients w ON w.mobile=c.mobile WHERE c.mobile<>'' ORDER BY t.id DESC LIMIT 2500`);
   const [clients]=await pool.query(`SELECT mobile,client_name,service,assigned_to,conversation_state FROM wf_clients ORDER BY client_name LIMIT 1500`);
   const [[dateRow]]=await pool.query("SELECT DATE_FORMAT(CURDATE(),'%Y-%m-%d') today");
   res.json({ok:true,cases,tasks:req.wfUser?.role==='EMPLOYEE'?tasks.filter(t=>t.assigned_to===req.wfUser.username):tasks,clients,today:dateRow.today,services,stages,taskStatuses});
  }catch(e){error(res,e,'Could not load Wayforward dashboard.');}
 });
 app.post(base+'/client-master',postOrigin,auth,testOnly,async(req,res)=>{
  const x=req.body||{},mobile=digits(x.mobile),name=limit(x.name,160);
  if(!okMobile(mobile)||!name)return res.status(400).json({ok:false,message:'Enter a client name and mobile with country code.'});
  try{await ensurePhase2(pool);
   await pool.execute(`INSERT INTO wf_clients(mobile,client_name) VALUES (?,?) ON DUPLICATE KEY UPDATE client_name=COALESCE((SELECT c.client_name FROM wf_master_clients c JOIN wf_master_contacts n ON n.master_id=c.id WHERE n.mobile=?),VALUES(client_name))`,[mobile,name,mobile]);
   res.json({ok:true,mobile});
  }catch(e){error(res,e,'Could not save client master.');}
 });
 app.post(base+'/case',postOrigin,auth,testOnly,async(req,res)=>{
  if(!req.body?.id)return res.status(409).json({ok:false,message:'Use New Job to create and assign work in one step.'});
  const x=req.body||{},id=x.id?positiveId(x.id):null,mobile=digits(x.mobile),title=limit(x.title,180),service=fixed(x.service),stage=fixed(x.stage),staff=limit(x.assignedTo,100),ref=limit(x.referenceNo,120),next=limit(x.nextAction,500),date=fixed(x.followupDate);
  if((x.id&&!id)||!okMobile(mobile)||!title||!services.includes(service)||![...stages,'ASSIGNED','WAITING_CLIENT','SUBMITTED_REVIEW','CANCELLED'].includes(stage)||!exactDay(date))return res.status(400).json({ok:false,message:'Check client mobile, case title, service, stage and follow-up date.'});
  try{await ensurePhase2(pool);await ensurePhase3F(pool);
   const conn=await pool.getConnection();let savedId,auditStage=stage,auditStaff=staff;
   try{await conn.beginTransaction();
    const [[client]]=await conn.execute('SELECT mobile FROM wf_clients WHERE mobile=?',[mobile]);
    if(!client){await conn.rollback();return res.status(400).json({ok:false,message:'Save the client in Client Master first.'});}
    if(id){
      const [[existing]]=await conn.execute('SELECT stage,assigned_to FROM wf_cases WHERE id=? AND mobile=? FOR UPDATE',[id,mobile]);
      const [[linked]]=await conn.execute('SELECT t.id FROM wf_tasks t JOIN wf_task_workflow w ON w.task_id=t.id WHERE t.case_id=? LIMIT 1',[id]);
      if(!existing||(!linked&&!stages.includes(stage))){await conn.rollback();return res.status(400).json({ok:false,message:'Invalid legacy case or stage.'});}
      const safeStage=linked?existing?.stage:stage,safeStaff=linked?existing?.assigned_to:staff;
      auditStage=safeStage;auditStaff=safeStaff;
      if(linked){const [[derived]]=await conn.execute(`SELECT ${jobStage('c')} stage FROM wf_cases c WHERE c.id=?`,[id]);auditStage=derived?.stage||safeStage;}
      const [r]=await conn.execute(`UPDATE wf_cases SET title=?,service=?,reference_no=?,assigned_to=?,stage=?,next_action=?,followup_date=? WHERE id=? AND mobile=?`,[title,service,ref,safeStaff,safeStage,next,date||null,id,mobile]);
      if(!r.affectedRows){await conn.rollback();return res.status(404).json({ok:false,message:'Case not found for this client.'});}
      savedId=id;
    }else{
      const [r]=await conn.execute(`INSERT INTO wf_cases(mobile,title,service,reference_no,assigned_to,stage,next_action,followup_date) VALUES (?,?,?,?,?,?,?,?)`,[mobile,title,service,ref,staff,stage,next,date||null]);savedId=r.insertId;
    }
    await conn.execute(`INSERT INTO wf_job_history(case_id,mobile,actor_name,action,title,service,stage,assigned_to,note)
      VALUES (?,?,?,?,?,?,?,?,?)`,[savedId,mobile,limit(req.wfUser?.displayName||'Admin',100),id?'UPDATED':'CREATED',title,service,auditStage,auditStaff,next]);
    await conn.commit();
   }catch(e){await conn.rollback();throw e;}finally{conn.release();}
   res.json({ok:true,id:savedId});
  }catch(e){error(res,e,'Could not save case.');}
 });
 app.post(base+'/task',postOrigin,auth,testOnly,async(req,res)=>{
  if(!req.body?.id)return res.status(409).json({ok:false,message:'Use New Job rather than a separate New Task.'});
  const x=req.body||{},id=x.id?positiveId(x.id):null,caseId=positiveId(x.caseId),task=limit(x.taskText,500),staff=limit(x.assignedTo,100),date=fixed(x.dueDate),status=fixed(x.status)||'PENDING';
  if((x.id&&!id)||!caseId||!task||!taskStatuses.includes(status)||!exactDay(date))return res.status(400).json({ok:false,message:'Check case, task description, status and due date.'});
  try{await ensurePhase2(pool);const [[c]]=await pool.execute('SELECT id FROM wf_cases WHERE id=?',[caseId]);if(!c)return res.status(404).json({ok:false,message:'Case not found.'});
   if(id){const [[locked]]=await pool.execute('SELECT task_id FROM wf_task_workflow WHERE task_id=?',[id]);if(locked)return res.status(409).json({ok:false,message:'Manage Phase 3 tasks from Staff Tasks to preserve review and notifications.'});const [r]=await pool.execute(`UPDATE wf_tasks SET task_text=?,assigned_to=?,due_date=?,status=?,completed_at=IF(?='COMPLETED',COALESCE(completed_at,NOW()),NULL) WHERE id=? AND case_id=?`,[task,staff,date||null,status,status,id,caseId]);if(!r.affectedRows)return res.status(404).json({ok:false,message:'Task not found for this case.'});res.json({ok:true,id});}
   else{const [r]=await pool.execute(`INSERT INTO wf_tasks(case_id,task_text,assigned_to,due_date,status,completed_at) VALUES (?,?,?,?,?,IF(?='COMPLETED',NOW(),NULL))`,[caseId,task,staff,date||null,status,status]);res.json({ok:true,id:r.insertId});}
  }catch(e){error(res,e,'Could not save task.');}
 });
 app.post(base+'/task-status',postOrigin,auth,testOnly,async(req,res)=>{
  const id=positiveId(req.body?.id),status=fixed(req.body?.status);
  if(!id||!taskStatuses.includes(status))return res.status(400).json({ok:false,message:'Invalid task or status.'});
  try{await ensurePhase2(pool);await ensurePhase3(pool);const [[locked]]=await pool.execute('SELECT task_id FROM wf_task_workflow WHERE task_id=?',[id]);if(locked)return res.status(409).json({ok:false,message:'Use Staff Tasks for Phase 3 review workflow.'});const [r]=await pool.execute(`UPDATE wf_tasks SET status=?,completed_at=IF(?='COMPLETED',COALESCE(completed_at,NOW()),NULL) WHERE id=?`,[status,status,id]);if(!r.affectedRows)return res.status(404).json({ok:false,message:'Task not found.'});res.json({ok:true});}
  catch(e){error(res,e,'Could not update task status.');}
 });


 // Phase 2C – document checklist. The case must belong to an existing Wayforward client.
 app.get(base+'/documents',auth,testOnly,async(req,res)=>{
  const mobile=digits(req.query.mobile);
  if(!okMobile(mobile))return res.status(400).json({ok:false,message:'Select a client.'});
  try{await ensurePhase2CD(pool);
   const [rows]=await pool.execute(`SELECT d.*,c.title case_title,c.mobile
      FROM wf_documents d JOIN wf_cases c ON c.id=d.case_id
      WHERE c.mobile=? ORDER BY d.id DESC LIMIT 300`,[mobile]);
   res.json({ok:true,rows});
  }catch(e){error(res,e,'Could not load document checklist.');}
 });
 app.post(base+'/document',postOrigin,auth,testOnly,async(req,res)=>{
  const x=req.body||{},id=x.id?positiveId(x.id):null,caseId=positiveId(x.caseId),title=limit(x.title,200),staff=limit(x.assignedTo,100),notes=limit(x.remarks,500),status=fixed(x.status),actor=limit(req.wfUser.displayName||req.wfUser.username||'Admin',100),due=fixed(x.dueDate),received=fixed(x.receivedDate);
  if((x.id&&!id)||!caseId||!title||!documentStatuses.includes(status)||!exactDay(due)||!exactDay(received)||!actor)return res.status(400).json({ok:false,message:'Check case, document title, status and dates.'});
  try{await ensurePhase2CD(pool);
   const conn=await pool.getConnection();
   try{await conn.beginTransaction();
    const [[c]]=await conn.execute('SELECT c.id FROM wf_cases c JOIN wf_clients w ON w.mobile=c.mobile WHERE c.id=?',[caseId]);
    if(!c){await conn.rollback();return res.status(404).json({ok:false,message:'Case not found.'});}
    const [[policy]]=await conn.execute('SELECT required FROM wf_main_document_policy WHERE case_id=? FOR UPDATE',[caseId]);if(policy?.required){await conn.rollback();return res.status(409).json({ok:false,message:'Mandatory checklist is managed in Main CRM'});}
    let docId=id,before=null;
    if(id){
     const [[old]]=await conn.execute('SELECT id,status,case_id FROM wf_documents WHERE id=? FOR UPDATE',[id]);
     if(!old){await conn.rollback();return res.status(404).json({ok:false,message:'Document not found.'});}
     const [[linked]]=await conn.execute('SELECT id FROM wf_main_document_files WHERE checklist_id=? LIMIT 1 FOR UPDATE',[id]);const [[oldPolicy]]=await conn.execute('SELECT required FROM wf_main_document_policy WHERE case_id=? FOR UPDATE',[old.case_id]);if(linked||oldPolicy?.required){await conn.rollback();return res.status(409).json({ok:false,message:'Linked or mandatory checklist is managed in Main CRM'});}
     before=old.status;
     await conn.execute('UPDATE wf_documents SET case_id=?,title=?,assigned_to=?,due_date=?,received_date=?,status=?,remarks=? WHERE id=?',[caseId,title,staff,due||null,received||null,status,notes,id]);
    }else{
     const [r]=await conn.execute('INSERT INTO wf_documents(case_id,title,assigned_to,due_date,received_date,status,remarks) VALUES (?,?,?,?,?,?,?)',[caseId,title,staff,due||null,received||null,status,notes]);docId=r.insertId;
    }
    await conn.execute('INSERT INTO wf_document_history(document_id,before_status,after_status,changed_by) VALUES (?,?,?,?)',[docId,before,status,actor]);
    await conn.commit();res.json({ok:true,id:docId});
   }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  }catch(e){error(res,e,'Could not save document checklist.');}
 });

 // Phase 2D – manual test-template sending, Meta-approved templates only.
 app.get(base+'/template-consent/:mobile',auth,testOnly,async(req,res)=>{
  const mobile=digits(req.params.mobile);
  if(!okMobile(mobile))return res.status(400).json({ok:false,message:'Invalid client.'});
  try{await ensurePhase2CD(pool);const [[row]]=await pool.execute('SELECT opted_in,purpose,recorded_by,updated_at FROM wf_template_consent WHERE mobile=?',[mobile]);res.json({ok:true,optedIn:!!row?.opted_in,purpose:row?.purpose||'',recordedBy:row?.recorded_by||'',version:consentVersion(row)});}
  catch(e){error(res,e,'Could not read consent status.');}
 });
 app.post(base+'/template-consent',postOrigin,auth,testOnly,async(req,res)=>{
  if(req.wfUser.role!=='ADMIN')return res.status(403).json({ok:false,message:'Admin only'});
  const mobile=digits(req.body?.mobile),consent=req.body?.optedIn,actor=limit(req.wfUser.displayName||req.wfUser.username||'Admin',100),purpose=limit(req.body?.purpose,150);
  if(!okMobile(mobile)||typeof consent!=='boolean'||(consent&&!purpose))return res.status(400).json({ok:false,message:'Enter consent choice and purpose.'});
  let c;try{await ensurePhase2CD(pool);c=await pool.getConnection();await c.beginTransaction();
   const [[client]]=await c.execute('SELECT mobile FROM wf_clients WHERE mobile=? FOR UPDATE',[mobile]);
   if(!client){await c.rollback();return res.status(404).json({ok:false,message:'Save the client before recording consent.'});}
   const [[prior]]=await c.execute('SELECT opted_in,purpose,recorded_by,updated_at FROM wf_template_consent WHERE mobile=? FOR UPDATE',[mobile]);
   if(req.body.version!==consentVersion(prior)){await c.rollback();return res.status(409).json({ok:false,message:'Consent changed or editor outdated; refresh before saving.'});}
   const [[link]]=await c.execute('SELECT master_id FROM wf_master_contacts WHERE mobile=?',[mobile]);
   await c.execute('INSERT INTO wf_template_consent(mobile,opted_in,purpose,recorded_by) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE opted_in=VALUES(opted_in),purpose=VALUES(purpose),recorded_by=VALUES(recorded_by)',[mobile,consent?1:0,purpose||'withdrawn',actor]);
   if(link)await c.execute('INSERT INTO wf_main_client_audit(client_id,actor,action,details) VALUES(?,?,?,?)',[link.master_id,actor,'CONSENT_SAVE',JSON.stringify({mobile,prior:prior||null,opted_in:consent,purpose})]);
   await c.commit();res.json({ok:true,optedIn:consent});
  }catch(e){if(c)await c.rollback().catch(()=>{});error(res,e,'Could not save consent.');}finally{c?.release();}
 });
 // Phase 3K: local template library is a preview/authoring resource, NEVER a send authorization.
 // Database records must not be treated as Meta approval, even if someone edits approval_status.
 app.get(base+'/local-templates',auth,testOnly,async(_req,res)=>{
  try{
   const [rows]=await pool.execute(`SELECT id,template_code,template_name,language_code,
    suggested_category,approval_status,service_category,purpose,body_text,parameter_labels
    FROM wf_local_message_templates WHERE active=1 ORDER BY id ASC LIMIT 200`);
   const safe=rows.map(t=>{
    let labels=[];
    try{const parsed=typeof t.parameter_labels==='string'?JSON.parse(t.parameter_labels):t.parameter_labels;
      if(Array.isArray(parsed))labels=parsed.map(x=>String(x).slice(0,120));}catch{}
    return {id:t.id,code:t.template_code,name:t.template_name,language:t.language_code,
      category:t.suggested_category,approvalStatus:t.approval_status,service:t.service_category,
      purpose:t.purpose,body:t.body_text,labels,parameterCount:labels.length};
   });
   res.json({ok:true,rows:safe});
  }catch(e){
   if(e?.code==='ER_NO_SUCH_TABLE')return res.status(404).json({ok:false,message:'Local template table missing. Run Wayforward_Template_Library_Setup.sql first.'});
   error(res,e,'Could not load local WhatsApp templates.');
  }
 });
 app.get(base+'/templates',auth,testOnly,async(_req,res)=>{
  try{const rows=await approvedTemplates();res.json({ok:true,rows});}
  catch(e){res.status(503).json({ok:false,message:e.message});}
 });
 app.post(base+'/template-send',postOrigin,auth,testOnly,async(req,res)=>{
  const mobile=digits(req.body?.mobile),name=fixed(req.body?.name),language=fixed(req.body?.language),params=req.body?.parameters;
  if(!okMobile(mobile)||!Array.isArray(params)||params.length>8||params.some(x=>typeof x!=='string'||!x.trim()||x.length>500)||!/^[-a-z0-9_]{1,120}$/i.test(name)||!/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(language))return res.status(400).json({ok:false,message:'Invalid recipient, template or parameters.'});
  try { if(!await communicationScope(pool,req.wfUser,mobile,req.body?.clientId??null,{legacy:req.body?.clientId==null}))return res.status(403).json({ok:false,message:'Recipient is outside authorized direct-client scope; B2B routing is blocked.'});
  }catch(e){return error(res,e,'Could not verify communication permissions.');}
  if(!recipientAllowed(mobile))return res.status(403).json({ok:false,message:recipientError()});
  try{await ensurePhase2CD(pool);await ensure4C(pool);
   const [[consent]]=await pool.execute('SELECT opted_in FROM wf_template_consent WHERE mobile=?',[mobile]);
   if(!consent||!Number(consent.opted_in))return res.status(403).json({ok:false,message:'Record customer opt-in before sending a template.'});
   const approved=await approvedTemplates();
   const template=approved.find(t=>t.name===name&&t.language===language);
   if(!template)return res.status(400).json({ok:false,message:'Template not found or not approved in Meta.'});
   if(template.parameterCount!==params.length)return res.status(400).json({ok:false,message:`This template needs ${template.parameterCount} body parameter(s).`});
   const config=metaConfig(),phone=env('WHATSAPP_PHONE_NUMBER_ID');
   if(!/^\d+$/.test(phone))return res.status(503).json({ok:false,message:'WhatsApp sender is missing.'});
   const components=params.length?[{type:'body',parameters:params.map(text=>({type:'text',text:text.trim()}))}]:undefined;
   const payload={messaging_product:'whatsapp',to:mobile,type:'template',template:{name,language:{code:language},...(components?{components}:{})}};
   const r=await metaMessageFetch(`https://graph.facebook.com/${config.version}/${phone}/messages`,{method:'POST',headers:{Authorization:`Bearer ${config.token}`,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
   const j=await r.json().catch(()=>({}));
   if(!r.ok)return res.status(502).json({ok:false,message:'Meta rejected the template.',metaError:String(j?.error?.message||'Unknown error').slice(0,250)});
   const messageId=j?.messages?.[0]?.id;
   if(!messageId)return res.status(502).json({ok:false,message:'Meta did not return a message ID.'});
   // Meta has already accepted the send: a local logging failure must not trigger a misleading retry.
   let logged=true;
   try{
    await pool.execute('INSERT INTO wf_template_sends(mobile,template_name,language_code,parameter_json,meta_message_id,send_status) VALUES (?,?,?,?,?,?)',[mobile,name,language,JSON.stringify(params),messageId,'ACCEPTED']);
    // Shared test-message log preserves the existing WhatsApp inbox.
    const preview=template.body.replace(/\{\{\s*(\d+)\s*\}\}/g,(_,n)=>params[Number(n)-1]||'');
    await pool.execute("INSERT INTO whatsapp_messages(wa_message_id,direction,mobile,message_type,body_text,delivery_status) VALUES (?,'outbound',?,'template',?,'accepted') ON DUPLICATE KEY UPDATE wa_message_id=wa_message_id",[messageId,mobile,preview]);
    await recordReply(pool,req.wfUser,mobile,messageId,'TEMPLATE');
   }catch(logErr){logged=false;console.error('[Wayforward template accepted but logging failed]',messageId,logErr?.message);}
   res.json({ok:true,messageId,notice:logged?'Meta accepted the request; delivery is not guaranteed.':'Meta accepted the message but local logging failed; do not resend without checking delivery.'});
  }catch(e){error(res,e,'Could not confirm template send. Check delivery before retrying.');}
 });

 app.post(base+'/reply',postOrigin,auth,testOnly,async(req,res)=>{
  const mobile=digits(req.body?.mobile),body=fixed(req.body?.text);
  if(!okMobile(mobile)||!body||body.length>4096)return res.status(400).json({ok:false,message:'Message must be 1–4096 characters.'});
  try { if(!await communicationScope(pool,req.wfUser,mobile,req.body?.clientId??null,{legacy:req.body?.clientId==null}))return res.status(403).json({ok:false,message:'Recipient is outside authorized direct-client scope; B2B routing is blocked.'});
  }catch(e){return error(res,e,'Could not verify communication permissions.');}
  if(!recipientAllowed(mobile))return res.status(403).json({ok:false,message:recipientError()});
  const phone=env('WHATSAPP_PHONE_NUMBER_ID'),token=env('WHATSAPP_ACCESS_TOKEN'),version=env('WHATSAPP_GRAPH_VERSION')||'v25.0';
  if(!/^\d+$/.test(phone)||!token||!/^v\d+\.\d+$/.test(version))return res.status(503).json({ok:false,message:'Meta WhatsApp configuration is incomplete.'});
  try{
   await ensurePhase2CD(pool);await ensure4C(pool);
   const [[last]]=await pool.execute("SELECT MAX(created_at) last_at FROM whatsapp_messages WHERE mobile=? AND direction='inbound'",[mobile]);
   if(!windowOpen(last?.last_at))return res.status(409).json({ok:false,message:'Customer-service window expired. Ask the recipient to message first; use an approved template if available.'});
   if(!await serviceReplyAllowed(pool,mobile,last?.last_at))return res.status(403).json({ok:false,message:'Customer has declined or withdrawn communication consent, or the reply is no longer eligible.'});
   const r=await metaMessageFetch(`https://graph.facebook.com/${version}/${phone}/messages`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',to:mobile,type:'text',text:{preview_url:false,body}}),signal:AbortSignal.timeout(15000)});
   const json=await r.json().catch(()=>({}));
   if(!r.ok)return res.status(502).json({ok:false,message:'Meta rejected the reply.',metaError:json?.error?.message||'Unknown Meta error'});
   const id=json?.messages?.[0]?.id;if(!id)return res.status(502).json({ok:false,message:'Meta did not return message ID.'});
   let logged=true;try{
   await pool.execute("INSERT INTO whatsapp_messages(wa_message_id,direction,mobile,message_type,body_text,delivery_status) VALUES (?,'outbound',?,'text',?,'accepted') ON DUPLICATE KEY UPDATE wa_message_id=wa_message_id",[id,mobile,body]);
   await recordReply(pool,req.wfUser,mobile,id,'CHAT');
   }catch(e){logged=false;console.error('[WF accepted reply audit failure]',id,e.message);}
   console.info('[Wayforward OUTGOING]',{to:'***'+mobile.slice(-4),messageId:id});res.json({ok:true,messageId:id,notice:logged?undefined:'Meta accepted reply but local audit failed. Check delivery before retrying.'});
  }catch(e){error(res,e,'Could not confirm WhatsApp reply. Check delivery before retrying.');}
 });
}
