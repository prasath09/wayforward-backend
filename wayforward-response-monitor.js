import {processMedia,followupReminders} from './wayforward-phase4d.js';
import {emit4C} from './wayforward-phase4c.js';
import {ensureReadReconciliation,unread} from './wayforward-read-reconciliation.js';
import {ensurePhase3F} from './wayforward-phase3f.js';
// Wayforward CRM Phase 2E: 24/7 configurable response monitoring.
// Shared WhatsApp test messages are READ ONLY; Wayforward metadata is stored in wf_* tables.
const digits=v=>String(v??'').replace(/\D/g,'');
const valid=m=>/^\d{8,15}$/.test(m);
const DEFAULT_REMINDER=2; // minutes, test default
const DEFAULT_ESCALATION=180; // minutes
let schemaPromise;
async function schema(pool){
 if(!schemaPromise)schemaPromise=(async()=>{
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_response_state (
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL PRIMARY KEY,
   resolved_through_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
   resolved_reason VARCHAR(500) NULL,
   resolved_by VARCHAR(100) NULL,
   snoozed_until DATETIME NULL,
   updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Old Phase 2E history stays unchanged and available for reference.
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_response_alerts (
   id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
   pending_start_id BIGINT UNSIGNED NOT NULL,
   reminder_hour INT NOT NULL,
   alert_type VARCHAR(20) NOT NULL,
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   UNIQUE KEY uq_wf_response_hour (mobile,pending_start_id,reminder_hour),
   KEY idx_wf_response_alerts (mobile,id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_response_audit (
   id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
   action VARCHAR(30) NOT NULL,
   actor VARCHAR(100) NOT NULL,
   reason VARCHAR(500) NULL,
   pending_message_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   KEY idx_wf_response_audit (mobile,id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_response_config (
   config_id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
   reminder_minutes INT NOT NULL DEFAULT 2,
   escalation_minutes INT NOT NULL DEFAULT 180,
   updated_by VARCHAR(100) NULL,
   updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.execute('INSERT IGNORE INTO wf_response_config(config_id,reminder_minutes,escalation_minutes) VALUES (1,?,?)',[DEFAULT_REMINDER,DEFAULT_ESCALATION]);
  // New table avoids confusing old *hourly* history with minute intervals and
  // makes each alert unique for its current configured interval.
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_response_alerts_v2 (
   id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
   pending_start_id BIGINT UNSIGNED NOT NULL,
   interval_minutes INT NOT NULL,
   reminder_bucket INT NOT NULL,
   alert_type VARCHAR(20) NOT NULL,
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   UNIQUE KEY uq_response_interval_bucket (mobile,pending_start_id,interval_minutes,reminder_bucket),
   KEY idx_response_alerts_v2 (mobile,id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
 })().catch(e=>{schemaPromise=null;throw e;});
 return schemaPromise;
}
async function config(pool){
 await schema(pool);
 const [[row]]=await pool.query('SELECT reminder_minutes,escalation_minutes,updated_by,updated_at FROM wf_response_config WHERE config_id=1');
 return {reminderMinutes:Number(row?.reminder_minutes||DEFAULT_REMINDER),escalationMinutes:Number(row?.escalation_minutes||DEFAULT_ESCALATION),updatedBy:row?.updated_by||'',updatedAt:row?.updated_at||null};
}
async function pending(pool,settings){
 await schema(pool);await ensurePhase3F(pool);await ensureReadReconciliation(pool);
 const [rows]=await pool.query(`SELECT m.mobile, MIN(m.id) pending_start_id,
  MAX(m.id) latest_inbound_id, MIN(m.created_at) first_at,
  TIMESTAMPDIFF(SECOND,MIN(m.created_at),NOW()) wall_seconds,
  COALESCE(c.client_name,'') client_name, COALESCE(c.assigned_to,'') assigned_to,
  COALESCE(c.last_read_id,0) last_read_id,
  SUM(CASE WHEN ${unread('m','c')} THEN 1 ELSE 0 END) pending_unread,
  rs.snoozed_until,
  (rs.snoozed_until IS NOT NULL AND rs.snoozed_until>NOW()) is_snoozed,
  (SELECT x.body_text FROM whatsapp_messages x WHERE x.mobile=m.mobile AND x.direction='inbound' ORDER BY x.created_at DESC,x.id DESC LIMIT 1) last_text
 FROM whatsapp_messages m
 LEFT JOIN wf_clients c ON c.mobile=m.mobile
 LEFT JOIN wf_response_state rs ON rs.mobile=m.mobile
 WHERE m.direction='inbound'
 AND m.id>COALESCE(rs.resolved_through_id,0)
 AND NOT EXISTS (SELECT 1 FROM whatsapp_messages o WHERE o.mobile=m.mobile
     AND o.direction='outbound' AND o.delivery_status IN ('accepted','sent','delivered','read')
     AND (o.created_at>m.created_at OR (o.created_at=m.created_at AND o.id>m.id)))
 GROUP BY m.mobile,c.client_name,c.assigned_to,c.last_read_id,rs.snoozed_until
 ORDER BY first_at ASC LIMIT 500`);
 return rows.map(x=>{
  const age=Math.max(0,Math.floor(Number(x.wall_seconds||0)/60));
  return {mobile:x.mobile,client_name:x.client_name,assigned_to:x.assigned_to,
   pending_start_id:Number(x.pending_start_id),latest_inbound_id:Number(x.latest_inbound_id),
   first_at:x.first_at,age_minutes:age,read:Number(x.pending_unread)===0,
   is_snoozed:!!Number(x.is_snoozed),snoozed_until:x.snoozed_until,
   last_text:x.last_text||'',reminder_bucket:Math.floor(age/settings.reminderMinutes),
   escalated:age>=settings.escalationMinutes};
 });
}
async function tick(pool){
 const settings=await config(pool),rows=await pending(pool,settings);
 for(const r of rows){
  if(r.reminder_bucket<1||r.is_snoozed)continue;
  try{
   const [recent]=await pool.execute('SELECT id FROM wf_response_alerts_v2 WHERE mobile=? AND pending_start_id=? AND created_at>DATE_SUB(NOW(), INTERVAL ? MINUTE) LIMIT 1',[r.mobile,r.pending_start_id,settings.reminderMinutes]);if(recent.length)continue;
   const [insert]=await pool.execute(`INSERT IGNORE INTO wf_response_alerts_v2(mobile,pending_start_id,interval_minutes,reminder_bucket,alert_type)
    VALUES (?,?,?,?,?)`,[r.mobile,r.pending_start_id,settings.reminderMinutes,r.reminder_bucket,r.escalated?'ESCALATION':'REMINDER']);
   if(insert.affectedRows)console.info('[WF RESPONSE ALERT]',{mobile:'***'+r.mobile.slice(-4),minutes:r.age_minutes,escalated:r.escalated});
  }catch(err){console.error('[WF RESPONSE MONITOR] alert insert failed',err?.message);}
 }
 return {settings,rows};
}
export function installWayforwardResponseMonitor(app,pool,auth,postOrigin,testOnly){
 const base='/api/wayforward';
 let busy=false;
 const scheduled=async()=>{if(busy)return;busy=true;try{const {rows,settings}=await tick(pool);await emit4C(pool,rows,settings);}catch(e){console.error('[WF RESPONSE MONITOR]',e?.message);}finally{busy=false;}};
 // Works continuously, including nights and Sundays. Node process must remain running.
 const mediaTimer=setInterval(()=>void processMedia(pool).catch(e=>console.error('[WF media]',e.message)),15000);mediaTimer.unref?.();
 const followTimer=setInterval(()=>void followupReminders(pool).catch(e=>console.error('[WF followup]',e.message)),60000);followTimer.unref?.();
 const timer=setInterval(scheduled,20000);timer.unref?.();
 setImmediate(scheduled);
 app.get(base+'/response-monitor',auth,testOnly,async(req,res)=>{
  try{
   const snapshot=req.query?.snapshot==='1';
   const settings=snapshot?await config(pool):null;
   const result=snapshot?{settings,rows:await pending(pool,settings)}:await tick(pool);
   const {settings:currentSettings,rows}=result;
   const [events]=await pool.execute(`SELECT a.id,a.mobile,a.pending_start_id,a.interval_minutes,a.reminder_bucket,a.alert_type,a.created_at
    FROM wf_response_alerts_v2 a WHERE a.interval_minutes=? ORDER BY a.id DESC LIMIT 250`,[currentSettings.reminderMinutes]);
   const byKey=new Map(rows.map(r=>[r.mobile+'|'+r.pending_start_id,r]));
   const alerts=events.filter(a=>{
    const r=byKey.get(a.mobile+'|'+a.pending_start_id);
    return r&&!r.is_snoozed&&r.reminder_bucket===Number(a.reminder_bucket);
   }).map(a=>({...a,...byKey.get(a.mobile+'|'+a.pending_start_id)}));
   res.json({ok:true,rows,alerts,officeHours:false,settings:currentSettings,summary:{pending:rows.length,unread:rows.filter(r=>!r.read).length,readUnanswered:rows.filter(r=>r.read).length,escalated:rows.filter(r=>r.escalated).length}});
  }catch(err){console.error('[WF RESPONSE MONITOR]',err);res.status(500).json({ok:false,message:'Could not load response monitoring.'});}
 });
 const adminOnly=(req,res,next)=>req.wfUser?.role==='ADMIN'?next():res.status(403).json({ok:false,message:'Administrator access required.'});
 app.get(base+'/response-monitor/settings',auth,testOnly,adminOnly,async(req,res)=>{
  try{res.json({ok:true,settings:await config(pool),actor:String(req.wfUser.displayName||req.wfUser.username||'Admin').slice(0,100)});}
  catch(err){console.error('[WF RESPONSE SETTINGS]',err?.message);res.status(500).json({ok:false,message:'Could not load reminder settings.'});}
 });
 app.post(base+'/response-monitor/settings',postOrigin,auth,testOnly,adminOnly,async(req,res)=>{
  const reminder=Number(req.body?.reminderMinutes),escalation=Number(req.body?.escalationMinutes);
  const actor=String(req.wfUser.displayName||req.wfUser.username||'Admin').slice(0,100);
  if(!Number.isSafeInteger(reminder)||reminder<1||reminder>120||!Number.isSafeInteger(escalation)||escalation<1||escalation>10080)
   return res.status(400).json({ok:false,message:'Reminder must be 1–120 minutes; escalation must be 1–10080 minutes.'});
  let conn;try{
   await schema(pool);conn=await pool.getConnection();await conn.beginTransaction();
   await conn.execute('UPDATE wf_response_config SET reminder_minutes=?,escalation_minutes=?,updated_by=? WHERE config_id=1',[reminder,escalation,actor]);
   await conn.execute(`INSERT INTO wf_response_audit(mobile,action,actor,reason,pending_message_id) VALUES ('','SETTINGS',?,?,0)`,[actor,`Reminder ${reminder} min; escalation ${escalation} min; 24/7`]);
   await conn.commit();res.json({ok:true,settings:{reminderMinutes:reminder,escalationMinutes:escalation,updatedBy:actor},actor});
  }catch(err){if(conn)await conn.rollback().catch(()=>{});console.error('[WF RESPONSE SETTINGS]',err?.message);res.status(500).json({ok:false,message:'Could not save reminder settings. Please retry.'});}finally{conn?.release();}
 });
 app.get(base+'/response-monitor/message-status/:mobile',auth,testOnly,async(req,res)=>{
  const mobile=digits(req.params.mobile);
  if(!valid(mobile))return res.status(400).json({ok:false,message:'Invalid mobile.'});
  try{
   await schema(pool);
   const [[row]]=await pool.execute('SELECT resolved_through_id,resolved_by,resolved_reason FROM wf_response_state WHERE mobile=? LIMIT 1',[mobile]);
   res.json({ok:true,resolvedThroughId:Number(row?.resolved_through_id||0),resolvedBy:row?.resolved_by||'',reason:row?.resolved_reason||''});
  }catch(err){console.error('[WF RESPONSE MESSAGE STATUS]',err);res.status(500).json({ok:false,message:'Could not retrieve conversation close status.'});}
 });
 app.post(base+'/response-monitor/action',postOrigin,auth,testOnly,async(req,res)=>{
  const mobile=digits(req.body?.mobile),action=String(req.body?.action||'').toUpperCase();
  const actor=(String(req.wfUser?.displayName||'Admin').trim().slice(0,55)+' ['+String(req.wfUser?.username||'admin-key').slice(0,40)+']').slice(0,100);
  const reason=String(req.body?.reason||'').trim().slice(0,500);
  const messageId=Number(req.body?.messageId);
  if(!valid(mobile)||!['SNOOZE','RESOLVE','REOPEN','RESOLVE_MESSAGE'].includes(action)||!actor||((action==='RESOLVE'||action==='REOPEN')&&!reason))
   return res.status(400).json({ok:false,message:'Valid mobile, action, staff name and resolution/reopen reason required.'});
  let conn;try{
   await schema(pool);
   const settings=await config(pool),rows=await pending(pool,settings),item=rows.find(r=>r.mobile===mobile);
   conn=await pool.getConnection();await conn.beginTransaction();
   if(action==='RESOLVE_MESSAGE'){
    if(!Number.isSafeInteger(messageId)||messageId<1)return res.status(400).json({ok:false,message:'Invalid message ID.'});
    const [[msg]]=await conn.execute('SELECT id FROM whatsapp_messages WHERE id=? AND mobile=? AND direction=\'inbound\' LIMIT 1',[messageId,mobile]);
    if(!msg)return res.status(404).json({ok:false,message:'This incoming WhatsApp message was not found.'});
    await conn.execute('INSERT IGNORE INTO wf_response_state(mobile) VALUES (?)',[mobile]);
    const [[prev]]=await conn.execute('SELECT resolved_through_id FROM wf_response_state WHERE mobile=? FOR UPDATE',[mobile]);
    const before=Number(prev?.resolved_through_id||0);
    // Close only up to the explicitly selected message. Never dismiss a later inbound message.
    await conn.execute(`INSERT INTO wf_response_state(mobile,resolved_through_id,resolved_reason,resolved_by,snoozed_until)
     VALUES (?,?,?,?,NULL) ON DUPLICATE KEY UPDATE
     resolved_through_id=GREATEST(resolved_through_id,VALUES(resolved_through_id)),
     resolved_reason=IF(VALUES(resolved_through_id)>=resolved_through_id,VALUES(resolved_reason),resolved_reason),
     resolved_by=IF(VALUES(resolved_through_id)>=resolved_through_id,VALUES(resolved_by),resolved_by),snoozed_until=NULL`,
     [mobile,messageId,reason||'Closed from chat; no reply required.',actor]);
    // Explicitly marking handled also marks this incoming message as read, not future messages.
    await conn.execute(`INSERT INTO wf_clients(mobile,last_read_id) VALUES (?,?) ON DUPLICATE KEY UPDATE last_read_id=GREATEST(last_read_id,VALUES(last_read_id))`,[mobile,messageId]);
    if(messageId>before)await conn.execute(`INSERT INTO wf_response_audit(mobile,action,actor,reason,pending_message_id) VALUES (?,?,?,?,?)`,
     [mobile,'CLOSE_MESSAGE',actor,reason||'Closed from chat; no reply required.',messageId]);
    const [[after]]=await conn.execute('SELECT resolved_through_id FROM wf_response_state WHERE mobile=?',[mobile]);
    await conn.commit();return res.json({ok:true,resolvedThroughId:Number(after?.resolved_through_id||messageId)});
   }
   if(action==='SNOOZE'&&!item)return res.status(409).json({ok:false,message:'No outstanding message to snooze.'});
   if(action==='RESOLVE'&&!item)return res.status(409).json({ok:false,message:'No outstanding message to resolve.'});
   if(action==='SNOOZE'){
    await conn.execute(`INSERT INTO wf_response_state(mobile,snoozed_until) VALUES (?,DATE_ADD(NOW(),INTERVAL 1 HOUR))
     ON DUPLICATE KEY UPDATE snoozed_until=VALUES(snoozed_until)`,[mobile]);
   }else if(action==='RESOLVE'){
    await conn.execute(`INSERT INTO wf_response_state(mobile,resolved_through_id,resolved_reason,resolved_by,snoozed_until)
     VALUES (?,?,?,?,NULL) ON DUPLICATE KEY UPDATE
     resolved_through_id=GREATEST(resolved_through_id,VALUES(resolved_through_id)),resolved_reason=VALUES(resolved_reason),resolved_by=VALUES(resolved_by),snoozed_until=NULL`,
     [mobile,item.latest_inbound_id,reason,actor]);
   }else{
    await conn.execute(`UPDATE wf_response_state SET resolved_through_id=0,resolved_reason=NULL,resolved_by=NULL,snoozed_until=NULL WHERE mobile=?`,[mobile]);
   }
   await conn.execute(`INSERT INTO wf_response_audit(mobile,action,actor,reason,pending_message_id) VALUES (?,?,?,?,?)`,
    [mobile,action,actor,reason||null,item?.latest_inbound_id||0]);
   await conn.commit();res.json({ok:true});
  }catch(err){console.error('[WF RESPONSE ACTION]',err);res.status(500).json({ok:false,message:'Response action failed.'});}finally{if(conn){await conn.rollback().catch(()=>{});conn.release();}}
 });
 app.get(base+'/response-monitor/audit/:mobile',auth,testOnly,async(req,res)=>{
  const mobile=digits(req.params.mobile);if(!valid(mobile))return res.status(400).json({ok:false,message:'Invalid mobile.'});
  try{await schema(pool);const [rows]=await pool.execute('SELECT id,action,actor,reason,pending_message_id,created_at FROM wf_response_audit WHERE mobile=? ORDER BY id DESC LIMIT 100',[mobile]);res.json({ok:true,rows});}
  catch(e){res.status(500).json({ok:false,message:'Unable to load response history.'});}
 });
}
