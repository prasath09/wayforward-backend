import {controlGuard} from './wayforward-main-controls.js';
import {ensure4D,closeJobFollowup} from './wayforward-phase4d.js';
// Wayforward Phase 3: staff management and task lifecycle. Does not touch textile tables.
import crypto from 'node:crypto';
import {lockJobForTask,billedJob} from './wayforward-job-state.js';
const clean=(v,n=200)=>String(v??'').trim().slice(0,n);
const validId=x=>Number.isSafeInteger(Number(x))&&Number(x)>0?Number(x):null;
const username=x=>/^[a-z][a-z0-9._-]{2,39}$/.test(x);
const statuses=['ASSIGNED','ACKNOWLEDGED','IN_PROGRESS','WAITING_CLIENT','SUBMITTED_REVIEW','COMPLETED','REOPENED','CANCELLED'];
const priorities=['LOW','NORMAL','HIGH','URGENT'];
let installed;
export async function ensurePhase3(pool){
 if(!installed)installed=(async()=>{
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_bill_jobs (bill_id BIGINT UNSIGNED NOT NULL,case_id BIGINT UNSIGNED NOT NULL UNIQUE,PRIMARY KEY(bill_id,case_id)) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_staff (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(40) NOT NULL UNIQUE,
    display_name VARCHAR(100) NOT NULL,
    role ENUM('ADMIN','TEAM_LEAD','EMPLOYEE') NOT NULL DEFAULT 'EMPLOYEE',
    password_salt VARCHAR(64) NOT NULL,
    password_hash VARCHAR(128) NOT NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    token_version INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_task_workflow (
    task_id BIGINT UNSIGNED PRIMARY KEY,
    assignee_id BIGINT UNSIGNED NOT NULL,
    priority VARCHAR(12) NOT NULL DEFAULT 'NORMAL',
    current_status VARCHAR(30) NOT NULL DEFAULT 'ASSIGNED',
    source_message_id BIGINT UNSIGNED NULL,
    instructions TEXT NULL,
    updated_by VARCHAR(100) NOT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY idx_wftw_staff(assignee_id,current_status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_task_events (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    task_id BIGINT UNSIGNED NOT NULL,
    actor_id BIGINT UNSIGNED NULL,
    action VARCHAR(35) NOT NULL,
    from_status VARCHAR(30) NULL,
    to_status VARCHAR(30) NOT NULL,
    comment TEXT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_wfte_task(task_id,id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_task_overdue_alerts (
    task_id BIGINT UNSIGNED NOT NULL,
    alert_date DATE NOT NULL,
    PRIMARY KEY(task_id,alert_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_staff_notifications (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    staff_id BIGINT UNSIGNED NOT NULL,
    task_id BIGINT UNSIGNED NULL,
    kind VARCHAR(30) NOT NULL,
    title VARCHAR(200) NOT NULL,
    message VARCHAR(500) NOT NULL DEFAULT '',
    read_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_wfsn_staff(staff_id,read_at,id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
 })().catch(e=>{installed=null;throw e;});
 return installed;
}
export function passwordHash(password,salt){return crypto.scryptSync(password,salt,64,{N:16384,r:8,p:1}).toString('hex');}
export async function authenticateStaff(pool,user,password){
 await ensurePhase3(pool);
 const [rows]=await pool.execute('SELECT id,username,display_name,role,active,token_version,password_salt,password_hash FROM wf_staff WHERE username=? LIMIT 1',[user]);
 const s=rows[0];if(!s||!s.active)return null;
 const candidate=Buffer.from(passwordHash(password,s.password_salt),'hex');const actual=Buffer.from(s.password_hash,'hex');
 if(actual.length!==candidate.length||!crypto.timingSafeEqual(candidate,actual))return null;
 return {id:Number(s.id),username:s.username,displayName:s.display_name,role:s.role,tokenVersion:Number(s.token_version)};
}
const admin=req=>req.wfUser?.role==='ADMIN';
const adminOnly=(req,res,next)=>admin(req)?next():res.status(403).json({ok:false,message:'Admin permission required.'});
const requireUser=(req,res,next)=>req.wfUser?next():res.status(401).json({ok:false,message:'Sign in required.'});
const failure=(res,e)=>{if(e.status)return res.status(e.status).json({ok:false,message:e.message});console.error('[WF Phase3]',e?.message);res.status(500).json({ok:false,message:'Phase 3 request failed; check server logs.'});};
async function notify(conn,staffId,taskId,kind,title,message=''){
 await conn.execute('INSERT INTO wf_staff_notifications(staff_id,task_id,kind,title,message) VALUES (?,?,?,?,?)',[staffId,taskId,kind,title.slice(0,200),message.slice(0,500)]);
}
async function notifyAdmins(conn,taskId,kind,title,message=''){
 const [admins]=await conn.query("SELECT id FROM wf_staff WHERE active=1 AND role IN ('ADMIN','TEAM_LEAD')");
 // Write the legacy admin-key copy first; named accounts get independent copies.
 await notify(conn,0,taskId,kind,title,message);
 for(const x of admins)await notify(conn,Number(x.id),taskId,kind,title,message);
}
export function installWayforwardPhase3(app,pool,origin){
 let overdueBusy=false;
 const overdueTick=async()=>{
  if(overdueBusy)return;overdueBusy=true;let conn;
  try{await ensurePhase3(pool);
   const [tasks]=await pool.query(`SELECT t.id,w.assignee_id,t.task_text
     FROM wf_tasks t JOIN wf_task_workflow w ON w.task_id=t.id
     WHERE t.due_date < DATE(UTC_TIMESTAMP()+INTERVAL 330 MINUTE)
     AND w.current_status NOT IN ('COMPLETED','CANCELLED') ORDER BY t.due_date LIMIT 100`);
   for(const t of tasks){conn=await pool.getConnection();try{await conn.beginTransaction();
    const [insert]=await conn.execute(`INSERT IGNORE INTO wf_task_overdue_alerts(task_id,alert_date)
      VALUES (?,DATE(UTC_TIMESTAMP()+INTERVAL 330 MINUTE))`,[t.id]);
    if(insert.affectedRows){await notify(conn,Number(t.assignee_id),t.id,'OVERDUE','Assigned task overdue',t.task_text);
     await notifyAdmins(conn,t.id,'OVERDUE','Overdue employee task',t.task_text);}
    await conn.commit();}catch(e){await conn.rollback().catch(()=>{});throw e;}finally{conn.release();conn=null;}}
  }catch(e){console.error('[WF Phase3 overdue]',e?.message);}finally{if(conn)conn.release();overdueBusy=false;}
 };
 const taskTimer=setInterval(overdueTick,60000);taskTimer.unref?.();setImmediate(overdueTick);
 const base='/api/wayforward/phase3';
 app.get(base+'/staff',requireUser,async(req,res)=>{
  try{await ensurePhase3(pool);const [rows]=await pool.query('SELECT id,username,display_name,role,active FROM wf_staff ORDER BY active DESC,display_name');res.json({ok:true,rows:admin(req)?rows:rows.filter(s=>s.active).map(s=>({id:s.id,display_name:s.display_name,username:s.username,role:s.role}))});}catch(e){failure(res,e);}
 });
 app.post(base+'/staff',origin,adminOnly,async(req,res)=>{
  const x=req.body||{},name=clean(x.displayName,100),user=clean(x.username,40).toLowerCase(),role=clean(x.role),pass=String(x.password||'');
  if(!name||!username(user)||!['EMPLOYEE','TEAM_LEAD','ADMIN'].includes(role)||pass.length<12||pass.length>256)return res.status(400).json({ok:false,message:'Enter username (3+ characters), name, role and password (12–256 characters).'});
  try{await ensurePhase3(pool);const salt=crypto.randomBytes(24).toString('hex');const hash=passwordHash(pass,salt);const [r]=await pool.execute('INSERT INTO wf_staff(username,display_name,role,password_salt,password_hash) VALUES(?,?,?,?,?)',[user,name,role,salt,hash]);res.json({ok:true,id:r.insertId});}catch(e){if(e.code==='ER_DUP_ENTRY')return res.status(409).json({ok:false,message:'Username already exists.'});failure(res,e);}
 });
 app.post(base+'/staff/status',origin,adminOnly,async(req,res)=>{
  const id=validId(req.body?.id),active=req.body?.active===true;
  if(!id||id===req.wfUser.id)return res.status(400).json({ok:false,message:'Invalid staff or cannot deactivate own account.'});
  try{await ensurePhase3(pool);const [r]=await pool.execute('UPDATE wf_staff SET active=?,token_version=token_version+1 WHERE id=?',[active?1:0,id]);res.json({ok:!!r.affectedRows});}catch(e){failure(res,e);}
 });
 app.post(base+'/staff/password',origin,adminOnly,async(req,res)=>{
  const id=validId(req.body?.id),pass=String(req.body?.password||'');if(!id||pass.length<12||pass.length>256)return res.status(400).json({ok:false,message:'New password must contain 12–256 characters.'});
  try{const salt=crypto.randomBytes(24).toString('hex');const hash=passwordHash(pass,salt);const [r]=await pool.execute('UPDATE wf_staff SET password_salt=?,password_hash=?,token_version=token_version+1 WHERE id=?',[salt,hash,id]);res.json({ok:!!r.affectedRows});}catch(e){failure(res,e);}
 });
 app.get(base+'/tasks',requireUser,async(req,res)=>{
  try{await ensurePhase3(pool);const restrict=admin(req)||req.wfUser.role==='TEAM_LEAD'?false:true;
   const sql=`SELECT t.id,t.case_id,t.task_text,t.due_date,t.created_at,t.updated_at,c.mobile,c.title case_title,c.service,
      COALESCE(cm.client_name,cl.client_name,'') client_name,w.assignee_id,w.priority,w.current_status,w.instructions,w.source_message_id,
      s.display_name assignee_name,s.username assignee_username
      FROM wf_tasks t JOIN wf_task_workflow w ON w.task_id=t.id
      JOIN wf_cases c ON c.id=t.case_id LEFT JOIN wf_clients cl ON cl.mobile=c.mobile LEFT JOIN wf_job_details jd ON jd.case_id=c.id LEFT JOIN wf_master_clients cm ON cm.id=jd.client_master_id
      JOIN wf_staff s ON s.id=w.assignee_id ${restrict?'WHERE w.assignee_id=?':''} ORDER BY t.id DESC LIMIT 500`;
   const [rows]=restrict?await pool.execute(sql,[req.wfUser.id]):await pool.query(sql);res.json({ok:true,rows,statuses,priorities});
  }catch(e){failure(res,e);}
 });
 app.post(base+'/tasks',origin,adminOnly,async(req,res)=>{
  const x=req.body||{},caseId=validId(x.caseId),assigneeId=validId(x.assigneeId),sourceId=x.sourceMessageId?validId(x.sourceMessageId):null,title=clean(x.title,500),instructions=clean(x.instructions,3000),priority=clean(x.priority||'NORMAL'),due=clean(x.dueDate,10);
  if(!caseId||!assigneeId||!title||!priorities.includes(priority)||(x.sourceMessageId&&!sourceId)||(due&&!/^\d{4}-\d{2}-\d{2}$/.test(due)))return res.status(400).json({ok:false,message:'Check case, employee, title, priority and dates.'});
  let conn;try{await ensurePhase3(pool);conn=await pool.getConnection();await conn.beginTransaction();
   const [[c]]=await conn.execute('SELECT mobile FROM wf_cases WHERE id=? FOR UPDATE',[caseId]);const [[staff]]=await conn.execute('SELECT username,display_name FROM wf_staff WHERE id=? AND active=1',[assigneeId]);
   if(!c||!staff){await conn.rollback();return res.status(400).json({ok:false,message:'Select a valid case and active employee.'});}
   if(await billedJob(conn,caseId)){await conn.rollback();return res.status(409).json({ok:false,message:'Cannot add work to a billed job.'});}
   if(sourceId){const [[m]]=await conn.execute('SELECT id FROM whatsapp_messages WHERE id=? AND mobile=? AND direction=\'inbound\'',[sourceId,c.mobile]);if(!m){await conn.rollback();return res.status(400).json({ok:false,message:'Source message does not belong to this client case.'});}}
   const [result]=await conn.execute('INSERT INTO wf_tasks(case_id,task_text,assigned_to,due_date,status) VALUES (?,?,?,?,?)',[caseId,title,staff.username,due||null,'PENDING']);
   const id=result.insertId;await conn.execute('INSERT INTO wf_task_workflow(task_id,assignee_id,priority,current_status,source_message_id,instructions,updated_by) VALUES (?,?,?,?,?,?,?)',[id,assigneeId,priority,'ASSIGNED',sourceId,instructions,req.wfUser.username]);
   await conn.execute('INSERT INTO wf_task_events(task_id,actor_id,action,to_status,comment) VALUES (?,?,?,?,?)',[id,req.wfUser.id,'CREATE','ASSIGNED',instructions]);
   await notify(conn,assigneeId,id,'ASSIGNED','New task assigned',title);await conn.commit();res.json({ok:true,id});
  }catch(e){if(conn)await conn.rollback().catch(()=>{});failure(res,e);}finally{conn?.release();}
 });
 app.post(base+'/tasks/:id/status',origin,requireUser,async(req,res)=>{
  const id=validId(req.params.id),requested=clean(req.body?.status),next=requested==='ACKNOWLEDGED'?'IN_PROGRESS':requested,comment=clean(req.body?.comment,3000);
  if(!id||!statuses.includes(next))return res.status(400).json({ok:false,message:'Invalid task/status.'});
  let conn;try{await ensurePhase3(pool);await ensure4D(pool);conn=await pool.getConnection();await conn.beginTransaction();
   const caseId=await lockJobForTask(conn,id);
   const [[r]]=await conn.execute(`SELECT w.current_status,w.assignee_id,t.task_text FROM wf_task_workflow w JOIN wf_tasks t ON t.id=w.task_id WHERE w.task_id=? FOR UPDATE`,[id]);
   if(!r){await conn.rollback();return res.status(404).json({ok:false,message:'Task not found.'});}
   const isAdmin=admin(req),isAssignee=Number(r.assignee_id)===req.wfUser.id;
   if(!isAdmin&&!isAssignee){await conn.rollback();return res.status(403).json({ok:false,message:'Only the assignee or Admin can change this task.'});}
   if(!caseId||await billedJob(conn,caseId)){await conn.rollback();return res.status(409).json({ok:false,message:'Billed jobs are locked; review invoice before changing work.'});}
   const allowed=isAdmin?{SUBMITTED_REVIEW:['COMPLETED','REOPENED'],COMPLETED:['REOPENED'],ASSIGNED:['CANCELLED','REOPENED'],ACKNOWLEDGED:['CANCELLED','REOPENED'],IN_PROGRESS:['CANCELLED','REOPENED'],WAITING_CLIENT:['CANCELLED','REOPENED'],REOPENED:['CANCELLED']}
    :{ASSIGNED:['ACKNOWLEDGED','IN_PROGRESS'],ACKNOWLEDGED:['IN_PROGRESS','WAITING_CLIENT','SUBMITTED_REVIEW'],IN_PROGRESS:['WAITING_CLIENT','SUBMITTED_REVIEW'],WAITING_CLIENT:['IN_PROGRESS','SUBMITTED_REVIEW'],REOPENED:['ACKNOWLEDGED','IN_PROGRESS']};
   const ownAllowed=isAssignee?{ASSIGNED:['IN_PROGRESS'],ACKNOWLEDGED:['IN_PROGRESS','WAITING_CLIENT','SUBMITTED_REVIEW'],IN_PROGRESS:['WAITING_CLIENT','SUBMITTED_REVIEW'],WAITING_CLIENT:['IN_PROGRESS','SUBMITTED_REVIEW'],REOPENED:['IN_PROGRESS']}:{};
   if(![...(allowed[r.current_status]||[]),...(ownAllowed[r.current_status]||[])].includes(next)){await conn.rollback();return res.status(409).json({ok:false,message:'Invalid status transition. Submit for review before Admin approval.'});}
   if(['WAITING_CLIENT','REOPENED','CANCELLED'].includes(next)&&!comment){await conn.rollback();return res.status(400).json({ok:false,message:'Enter a reason for this change.'});}
   await controlGuard(conn,id,next);
   await conn.execute('UPDATE wf_task_workflow SET current_status=?,updated_by=? WHERE task_id=?',[next,req.wfUser.username,id]);
   await conn.execute('UPDATE wf_tasks SET status=?,completed_at=IF(?=\'COMPLETED\',NOW(),NULL) WHERE id=?',[next==='COMPLETED'?'COMPLETED':next==='CANCELLED'?'CANCELLED':'IN_PROGRESS',next,id]);
   await conn.execute('INSERT INTO wf_task_events(task_id,actor_id,action,from_status,to_status,comment) VALUES (?,?,?,?,?,?)',[id,req.wfUser.id||null,(['ASSIGNED','REOPENED'].includes(r.current_status)&&next==='IN_PROGRESS')?'ACKNOWLEDGE':'STATUS',r.current_status,next,comment]);
   if(next==='IN_PROGRESS'&&['ASSIGNED','REOPENED'].includes(r.current_status))await notifyAdmins(conn,id,'ACKNOWLEDGED','Job acknowledged',req.wfUser.displayName+' · '+r.task_text);
   else if(next==='SUBMITTED_REVIEW')await notifyAdmins(conn,id,'REVIEW','Task submitted for review',r.task_text);
   else if(['REOPENED','COMPLETED','CANCELLED'].includes(next))await notify(conn,Number(r.assignee_id),id,next,'Task '+next.toLowerCase(),comment||r.task_text);
   if(['COMPLETED','CANCELLED'].includes(next))await closeJobFollowup(conn,caseId,req.wfUser);
   await conn.commit();res.json({ok:true,status:next});
  }catch(e){if(conn)await conn.rollback().catch(()=>{});failure(res,e);}finally{conn?.release();}
 });
 app.post(base+'/tasks/:id/reassign',origin,adminOnly,async(req,res)=>{
  const id=validId(req.params.id),assignee=validId(req.body?.assigneeId),comment=clean(req.body?.comment,500);if(!id||!assignee)return res.status(400).json({ok:false,message:'Select a task and employee.'});
  let conn;try{conn=await pool.getConnection();await conn.beginTransaction();const caseId=await lockJobForTask(conn,id);if(!caseId||await billedJob(conn,caseId)){await conn.rollback();return res.status(409).json({ok:false,message:'Missing or billed job cannot be reassigned.'});}const [[s]]=await conn.execute('SELECT username,display_name FROM wf_staff WHERE id=? AND active=1',[assignee]);const [[old]]=await conn.execute('SELECT assignee_id,current_status FROM wf_task_workflow WHERE task_id=? FOR UPDATE',[id]);
   if(!s||!old){await conn.rollback();return res.status(404).json({ok:false,message:'Task or employee missing.'});}
   await controlGuard(conn,id,'REASSIGN');
   await conn.execute('UPDATE wf_task_workflow SET assignee_id=?,current_status=\'ASSIGNED\',updated_by=? WHERE task_id=?',[assignee,req.wfUser.username,id]);
   await conn.execute('UPDATE wf_tasks SET assigned_to=?,status=\'PENDING\',completed_at=NULL WHERE id=?',[s.username,id]);
   const [[count]]=await conn.execute('SELECT COUNT(*) n FROM wf_tasks WHERE case_id=?',[caseId]);
   if(Number(count.n)===1){await conn.execute('UPDATE wf_cases SET assigned_to=? WHERE id=?',[s.display_name,caseId]);const [detailTable]=await conn.query("SHOW TABLES LIKE 'wf_job_details'");if(detailTable.length)await conn.execute('UPDATE wf_job_details SET assigned_staff_id=? WHERE case_id=?',[assignee,caseId]);}
   await conn.execute('INSERT INTO wf_task_events(task_id,actor_id,action,from_status,to_status,comment) VALUES (?,?,?,?,?,?)',[id,req.wfUser.id||null,'REASSIGN',old.current_status,'ASSIGNED',comment]);
   await notify(conn,assignee,id,'ASSIGNED','Task reassigned to you',comment);
   if(Number(old.assignee_id)!==assignee)await notify(conn,Number(old.assignee_id),id,'TRANSFER','Task transferred to another employee',comment);
   await conn.commit();res.json({ok:true});
  }catch(e){if(conn)await conn.rollback().catch(()=>{});failure(res,e);}finally{conn?.release();}
 });
 app.get(base+'/tasks/:id/events',requireUser,async(req,res)=>{
  const id=validId(req.params.id);if(!id)return res.status(400).json({ok:false,message:'Invalid task.'});
  try{await ensurePhase3(pool);const [[w]]=await pool.execute('SELECT assignee_id FROM wf_task_workflow WHERE task_id=?',[id]);if(!w)return res.status(404).json({ok:false,message:'Task not found.'});if(!admin(req)&&req.wfUser.role!=='TEAM_LEAD'&&Number(w.assignee_id)!==req.wfUser.id)return res.status(403).json({ok:false,message:'Not assigned.'});
   const [rows]=await pool.execute('SELECT e.*,COALESCE(s.display_name,\'Admin\') actor_name FROM wf_task_events e LEFT JOIN wf_staff s ON s.id=e.actor_id WHERE e.task_id=? ORDER BY e.id DESC',[id]);res.json({ok:true,rows});
  }catch(e){failure(res,e);}
 });
 app.get(base+'/notifications',requireUser,async(req,res)=>{
  try{await ensurePhase3(pool);   const [rows]=await pool.execute('SELECT * FROM wf_staff_notifications WHERE staff_id=? ORDER BY (read_at IS NULL) DESC,id DESC LIMIT 100',[req.wfUser.id]);const [[count]]=await pool.execute('SELECT COUNT(*) unread FROM wf_staff_notifications WHERE staff_id=? AND read_at IS NULL',[req.wfUser.id]);res.json({ok:true,rows,unread:Number(count.unread)});
  }catch(e){failure(res,e);}
 });
 app.post(base+'/notifications/read',origin,requireUser,async(req,res)=>{
  const id=validId(req.body?.id),all=req.body?.all===true;if(!all&&!id)return res.status(400).json({ok:false,message:'Invalid notification.'});
  try{await ensurePhase3(pool);await pool.execute('UPDATE wf_staff_notifications SET read_at=COALESCE(read_at,NOW()) WHERE staff_id=?'+(all?'':' AND id=?'),all?[req.wfUser.id]:[req.wfUser.id,id]);res.json({ok:true});}catch(e){failure(res,e);}
 });
}
