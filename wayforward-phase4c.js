// Phase 4C: additive audit and durable per-account notification records.
import {ensurePhase3} from './wayforward-phase3.js';
import {ensurePhase3F} from './wayforward-phase3f.js';
let ready;
export function ensure4C(pool){
 if(!ready)ready=(async()=>{
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_reply_audit (
   wa_message_id VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin PRIMARY KEY,
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
   staff_id BIGINT UNSIGNED NOT NULL, staff_name VARCHAR(100) NOT NULL,
   username VARCHAR(40) NOT NULL, source VARCHAR(24) NOT NULL,
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_wfra_mobile(mobile,created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_notification_cursor4c (
   cursor_id TINYINT UNSIGNED PRIMARY KEY,last_message_id BIGINT UNSIGNED NOT NULL
  ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_notification_events4c (
   id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, staff_id BIGINT UNSIGNED NOT NULL,
   event_key VARCHAR(190) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
   category VARCHAR(16) NOT NULL, title VARCHAR(200) NOT NULL, message VARCHAR(500) NOT NULL,
   mobile VARCHAR(24) NOT NULL DEFAULT '', task_id BIGINT UNSIGNED NULL,
   read_at DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   UNIQUE KEY uq_wfn4_event(staff_id,event_key), KEY idx_wfn4_user(staff_id,read_at,id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
 })().catch(e=>{ready=null;throw e;});return ready;
}
export async function recordReply(conn,user,mobile,mid,source){
 await conn.execute(`INSERT IGNORE INTO wf_reply_audit(wa_message_id,mobile,staff_id,staff_name,username,source) VALUES (?,?,?,?,?,?)`,[mid,mobile,Number(user.id)||0,String(user.displayName||user.username||'Admin').slice(0,100),String(user.username||'admin-key').slice(0,40),source]);
}
const mins=(key,def)=>{const n=Number(process.env[key]);return Number.isInteger(n)&&n>=1&&n<=1440?n:def;};
const add=(pool,staff,key,category,title,message,mobile='',task=null)=>pool.execute(`INSERT IGNORE INTO wf_notification_events4c(staff_id,event_key,category,title,message,mobile,task_id) VALUES (?,?,?,?,?,?,?)`,[staff,key,category,title,String(message).slice(0,500),mobile,task]);
async function addReminder(pool,staff,key,prefix,minutes,category,title,message,mobile='',task=null){
 const [recent]=await pool.execute('SELECT id FROM wf_notification_events4c WHERE staff_id=? AND event_key LIKE ? AND created_at>DATE_SUB(NOW(), INTERVAL ? MINUTE) LIMIT 1',[staff,prefix+'%',minutes]);
 if(!recent.length)await add(pool,staff,key,category,title,message,mobile,task);
}
export async function emit4C(pool,rows,settings){
 await ensurePhase3(pool);await ensure4C(pool);
 const [staff]=await pool.query('SELECT id,username,display_name,role FROM wf_staff WHERE active=1');
 const admins=[0,...staff.filter(s=>s.role==='ADMIN'||s.role==='TEAM_LEAD').map(s=>Number(s.id))];
 const [assignments]=await pool.query(`SELECT DISTINCT c.mobile,w.assignee_id FROM wf_cases c JOIN wf_tasks t ON t.case_id=c.id JOIN wf_task_workflow w ON w.task_id=t.id WHERE w.current_status NOT IN ('COMPLETED','CANCELLED')`);
 const active=new Set(staff.map(s=>Number(s.id)));
 const recipientsFor=r=>new Set([...admins,...assignments.filter(a=>a.mobile===r.mobile&&active.has(Number(a.assignee_id))).map(a=>Number(a.assignee_id)),...staff.filter(s=>r.assigned_to&&[s.username,s.display_name].some(n=>n.toLowerCase()===String(r.assigned_to).toLowerCase())).map(s=>Number(s.id))]);
 // First deployment starts the cursor at the current end of the message log; pending legacy conversations are handled below.
 await pool.query(`INSERT IGNORE INTO wf_notification_cursor4c(cursor_id,last_message_id) SELECT 1,COALESCE(MAX(id),0) FROM whatsapp_messages`);
 const [[cursor]]=await pool.query('SELECT last_message_id FROM wf_notification_cursor4c WHERE cursor_id=1');
 const [incoming]=await pool.execute(`SELECT m.id,m.mobile,COALESCE(c.client_name,'') client_name,COALESCE(c.assigned_to,'') assigned_to FROM whatsapp_messages m LEFT JOIN wf_clients c ON c.mobile=m.mobile WHERE m.direction='inbound' AND m.id>? ORDER BY m.id LIMIT 500`,[cursor.last_message_id]);
 for(const r of incoming){for(const id of recipientsFor(r))await add(pool,id,`incoming:${r.mobile}:${r.id}`,'WHATSAPP','New WhatsApp message',r.client_name||'+'+r.mobile,r.mobile);await pool.execute('UPDATE wf_notification_cursor4c SET last_message_id=GREATEST(last_message_id,?) WHERE cursor_id=1',[r.id]);}
 for(const r of rows){
  const name=r.client_name||'+'+r.mobile;
  for(const id of recipientsFor(r)){
   await add(pool,id,`incoming:${r.mobile}:${r.latest_inbound_id}`,'WHATSAPP','New WhatsApp message',name,r.mobile);
   if(!r.is_snoozed&&r.reminder_bucket>=1)await addReminder(pool,id,`reminder:${r.mobile}:${r.pending_start_id}:${settings.reminderMinutes}:${r.reminder_bucket}`,`reminder:${r.mobile}:${r.pending_start_id}:`,settings.reminderMinutes,'WHATSAPP',r.escalated?'WhatsApp response escalation':'WhatsApp reply pending',name+' · '+r.age_minutes+' minutes pending',r.mobile);
  }
 }
 const ack=mins('WF_ACK_REMINDER_MINUTES',15),review=mins('WF_REVIEW_REMINDER_MINUTES',30);
 const [tasks]=await pool.query(`SELECT t.id,t.task_text,c.mobile,w.assignee_id,w.current_status, COALESCE((SELECT MAX(e.id) FROM wf_task_events e WHERE e.task_id=t.id),0) event_id, TIMESTAMPDIFF(MINUTE,w.updated_at,NOW()) age FROM wf_tasks t JOIN wf_task_workflow w ON w.task_id=t.id JOIN wf_cases c ON c.id=t.case_id WHERE w.current_status IN ('ASSIGNED','REOPENED','SUBMITTED_REVIEW')`);
 for(const t of tasks){const reviewing=t.current_status==='SUBMITTED_REVIEW',interval=reviewing?review:ack,bucket=Math.floor(Number(t.age)/interval);if(bucket<1)continue;
  const recipients=reviewing?admins:[Number(t.assignee_id)].filter(x=>active.has(x));
  for(const id of new Set(recipients))await addReminder(pool,id,`task:${t.id}:${t.event_id}:${t.current_status}:${interval}:${bucket}`,`task:${t.id}:${t.event_id}:${t.current_status}:`,interval,'JOBS',reviewing?'Admin review pending':'Job acknowledgement pending',t.task_text,t.mobile,t.id);
 }
}
export function install4C(app,pool,auth,origin,testOnly){
 const base='/api/wayforward/phase3/4c';
 const wrap=fn=>async(req,res)=>{try{await ensure4C(pool);await fn(req,res);}catch(e){console.error('[WF 4C]',e.message);res.status(500).json({ok:false,message:'Phase 4C request failed; check server logs.'});}};
 const shared='/api/wayforward/phase3/shared-notifications';
 const union=`SELECT 'job' origin,id,staff_id,task_id,kind,CASE WHEN kind='OVERDUE' THEN 'DEADLINES' ELSE 'JOBS' END category,title,message,'' mobile,read_at,created_at FROM wf_staff_notifications WHERE staff_id=? UNION ALL SELECT 'extra' origin,id,staff_id,task_id,'' kind,category,title,message,mobile,read_at,created_at FROM wf_notification_events4c WHERE staff_id=?`;
 app.get(shared,auth,wrap(async(req,res)=>{
  await ensurePhase3(pool);const p=Number(req.query.page||1);if(!Number.isSafeInteger(p)||p<1||p>100000)return res.status(400).json({ok:false,message:'Invalid page'});
  const size=Number(req.query.size||100),read=String(req.query.read||'ALL');if(![10,25,50,100].includes(size)||!['ALL','READ','UNREAD'].includes(read))return res.status(400).json({ok:false,message:'Invalid notification filter'});
  const staff=req.wfUser.id,only=req.query.unread==='1'||read==='UNREAD',category=String(req.query.category||'ALL');if(!['ALL','JOBS','WHATSAPP','DEADLINES'].includes(category))return res.status(400).json({ok:false,message:'Invalid category'});
  if(req.query.summary==='1'){const [[count]]=await pool.execute(`SELECT COUNT(*) unread FROM (${union}) n WHERE read_at IS NULL`,[staff,staff]);return res.set('Cache-Control','private, no-store').json({ok:true,unread:Number(count.unread)});}
  const conditions=[],args=[staff,staff];if(only)conditions.push('read_at IS NULL');else if(read==='READ')conditions.push('read_at IS NOT NULL');if(category!=='ALL'){conditions.push('category=?');args.push(category);}const where=conditions.length?' WHERE '+conditions.join(' AND '):'';
  const [rows]=await pool.execute(`SELECT * FROM (${union}) n${where} ORDER BY (read_at IS NULL) DESC,created_at DESC,origin,id DESC LIMIT ${size+1} OFFSET ${(p-1)*size}`,args);
  const [[count]]=await pool.execute(`SELECT COUNT(*) unread FROM (${union}) n WHERE read_at IS NULL`,[staff,staff]);
  const [breakdown]=await pool.execute(`SELECT origin,category,title,COUNT(*) total,SUM(read_at IS NULL) unread FROM (${union}) n GROUP BY origin,category,title ORDER BY unread DESC LIMIT 100`,[staff,staff]);
  const [categoryCounts]=await pool.execute(`SELECT category,COUNT(*) total,SUM(read_at IS NULL) unread FROM (${union}) n GROUP BY category`,[staff,staff]);
  res.set('Cache-Control','private, no-store').json({ok:true,rows:rows.slice(0,size),more:rows.length>size,page:p,size,unread:Number(count.unread),categoryCounts,breakdown,reminderSettings:{ackMinutes:mins('WF_ACK_REMINDER_MINUTES',15),reviewMinutes:mins('WF_REVIEW_REMINDER_MINUTES',30)}});
 }));
 app.post(shared+'/read',origin,auth,wrap(async(req,res)=>{
  await ensurePhase3(pool);const b=req.body||{},staff=req.wfUser.id,id=String(b.id??'');if(b.all!==true&&(!['job','extra'].includes(b.source)||!/^\d{1,18}$/.test(id)||id==='0'))return res.status(400).json({ok:false,message:'Invalid notification'});
  const c=await pool.getConnection();try{await c.beginTransaction();for(const [source,table] of [['job','wf_staff_notifications'],['extra','wf_notification_events4c']])if(b.all===true||b.source===source){await c.execute(`UPDATE ${table} SET read_at=COALESCE(read_at,NOW()) WHERE staff_id=?${b.all===true?'':' AND id=?'}`,b.all===true?[staff]:[staff,id]);}await c.commit();res.json({ok:true});}catch(e){await c.rollback();throw e;}finally{c.release();}
 }));
 app.get(base+'/notifications',auth,testOnly,wrap(async(req,res)=>{
  const [rows]=await pool.execute('SELECT * FROM wf_notification_events4c WHERE staff_id=? ORDER BY (read_at IS NULL) DESC,id DESC LIMIT 200',[req.wfUser.id]);
  const [[count]]=await pool.execute('SELECT COUNT(*) unread FROM wf_notification_events4c WHERE staff_id=? AND read_at IS NULL',[req.wfUser.id]);
  res.json({ok:true,rows,unread:Number(count.unread)});
 }));
 app.post(base+'/read',origin,auth,testOnly,wrap(async(req,res)=>{
  const id=Number(req.body?.id);if(req.body?.all!==true&&(!Number.isSafeInteger(id)||id<1))return res.status(400).json({ok:false,message:'Invalid notification.'});
  await pool.execute('UPDATE wf_notification_events4c SET read_at=COALESCE(read_at,NOW()) WHERE staff_id=?'+(req.body?.all===true?'':' AND id=?'),req.body?.all===true?[req.wfUser.id]:[req.wfUser.id,id]);res.json({ok:true});
 }));
 app.get(base+'/activity/:mobile',auth,testOnly,wrap(async(req,res)=>{
  const mobile=String(req.params.mobile);if(!/^\d{8,15}$/.test(mobile))return res.status(400).json({ok:false,message:'Invalid mobile.'});
  await ensurePhase3F(pool);
  // Existing close records are retained; existing outbound messages without an audit record are explicitly unattributed.
  const [reads]=await pool.execute(`SELECT 'READ' action,a.staff_name actor,a.staff_id,a.message_id reference,a.first_viewed_at created_at,'' detail FROM wf_message_read_audit a WHERE mobile=? ORDER BY first_viewed_at DESC,id DESC LIMIT 500`,[mobile]);
  const [replies]=await pool.execute(`SELECT 'REPLY' action,COALESCE(a.staff_name,'Not recorded') actor,a.staff_id,m.id reference,COALESCE(a.created_at,m.created_at) created_at,COALESCE(a.source,'Historical / external send') detail,m.delivery_status FROM whatsapp_messages m LEFT JOIN wf_reply_audit a ON a.wa_message_id=CONVERT(m.wa_message_id USING utf8mb4) COLLATE utf8mb4_bin WHERE m.mobile=? AND m.direction='outbound' ORDER BY m.id DESC LIMIT 500`,[mobile]);
  const [closes]=await pool.execute(`SELECT CASE WHEN action='REOPEN' THEN 'REOPEN' ELSE 'CLOSE' END action,actor,pending_message_id reference,created_at,reason detail FROM wf_response_audit WHERE mobile=? AND action IN ('CLOSE_MESSAGE','RESOLVE','REOPEN') ORDER BY id DESC LIMIT 500`,[mobile]);
  const rows=[...reads,...replies,...closes].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)).slice(0,500);res.json({ok:true,rows});
 }));
}
