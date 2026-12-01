import {jobRoute,saveJobRoute} from './wayforward-main-job-routing.js';
// Phase 3I: one canonical job creation transaction, backed by existing cases/tasks.
// This module never changes textile tables or deletes legacy Wayforward records.
import { ensurePhase3 } from './wayforward-phase3.js';
import { ensurePhase3F } from './wayforward-phase3f.js';

const s=(v,n=500)=>String(v??'').trim().slice(0,n);
const positive=v=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
const mobile=v=>String(v??'').replace(/\D/g,'');
const date=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''))&& !Number.isNaN(Date.parse(String(v)+'T00:00:00Z'))?String(v):null;
const services=new Set(['GST','Income Tax','TDS','ROC / MCA','Audit','DSC','FSSAI','MSME','Accounting','Other']);
const priorities=new Set(['LOW','NORMAL','HIGH','URGENT']);
let initialized;
export async function ensureUnifiedJobs(pool){
 if(!initialized)initialized=(async()=>{
  await ensurePhase3(pool);await ensurePhase3F(pool);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_employee_master (
   id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, employee_code VARCHAR(24) NOT NULL UNIQUE,
   username VARCHAR(40) NOT NULL UNIQUE, employee_name VARCHAR(100) NOT NULL,
   department VARCHAR(80) NOT NULL DEFAULT 'General', active TINYINT(1) NOT NULL DEFAULT 1,
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_job_details (
   case_id BIGINT UNSIGNED PRIMARY KEY, job_code VARCHAR(32) UNIQUE NULL,
   client_master_id BIGINT UNSIGNED NULL, period_label VARCHAR(40) NOT NULL DEFAULT '',
   description TEXT NOT NULL, priority VARCHAR(12) NOT NULL DEFAULT 'NORMAL',
   assigned_staff_id BIGINT UNSIGNED NOT NULL, source_message_id BIGINT UNSIGNED NULL,
   job_due_date DATE NOT NULL, next_followup_date DATE NULL,
   internal_remarks TEXT NULL, created_by VARCHAR(100) NOT NULL,
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   KEY idx_wfjd_staff(assigned_staff_id,job_due_date), KEY idx_wfjd_master(client_master_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Initial directory only. Staff login passwords are provisioned independently by Admin.
  for (const [code,user,name] of [['WF-EMP-001','prasath','Prasath'],['WF-EMP-002','guru','Guru'],['WF-EMP-003','shalini','Shalini']]) {
   await pool.execute('INSERT IGNORE INTO wf_employee_master(employee_code,username,employee_name) VALUES(?,?,?)',[code,user,name]);
  }
 })().catch(e=>{initialized=null;throw e;});
 return initialized;
}
export function installWayforwardUnifiedJobs(app,pool,origin){
 const base='/api/wayforward/phase3';
 const auth=(req,res,next)=>req.wfUser?next():res.status(401).json({ok:false,message:'Sign in first.'});
 const admin=(req,res,next)=>req.wfUser?.role==='ADMIN'?next():res.status(403).json({ok:false,message:'Admin account required.'});
 const fail=(res,e)=>{console.error('[WF unified jobs]',e);res.status(500).json({ok:false,message:'Job operation failed. Check application logs.'});};
 app.get(base+'/employee-master',auth,async(req,res)=>{
  try{await ensureUnifiedJobs(pool);
   const [rows]=await pool.query(`SELECT e.id,e.employee_code,e.employee_name,e.username,e.department,e.active,
    a.id AS staff_id,a.display_name AS staff_display_name,a.role,a.active AS login_active
    FROM wf_employee_master e LEFT JOIN wf_staff a ON a.username=e.username
    WHERE e.active=1 ORDER BY e.id`);
   res.json({ok:true,rows:rows.map(r=>({...r,staff_id:r.staff_id||null,can_assign:!!(r.staff_id&&r.login_active&&['EMPLOYEE','TEAM_LEAD','ADMIN'].includes(r.role))}))});
  }catch(e){fail(res,e);}
 });
 app.post(base+'/unified-jobs',origin,auth,admin,async(req,res)=>{
  const b=req.body||{};let m=mobile(b.mobile);const internal=b.clientIdentity===true;const masterId=b.clientMasterId?positive(b.clientMasterId):null;
  const title=s(b.title,180),service=s(b.service,80),period=s(b.periodLabel,40);
  const desc=s(b.description,3000),priority=s(b.priority||'NORMAL',12).toUpperCase();
  const assignee=positive(b.assigneeId),due=date(b.dueDate),follow=b.followupDate?date(b.followupDate):null;
  const reference=s(b.referenceNo,120),remarks=s(b.remarks,3000),source=b.sourceMessageId?positive(b.sourceMessageId):null;
  if((internal?!masterId:!/^\d{8,15}$/.test(m))||!title||!services.has(service)||!desc||!priorities.has(priority)||!assignee||!due||(b.followupDate&&!follow)||(b.sourceMessageId&&!source)||(b.clientMasterId&&!masterId))
   return res.status(400).json({ok:false,message:'Select a client, service, job title, instructions, active employee, priority and valid due date.'});
  let conn;
  try{
   await ensureUnifiedJobs(pool);
   conn=await pool.getConnection();await conn.beginTransaction();
   const [[emp]]=await conn.execute(`SELECT e.username,e.employee_name,a.id staff_id,a.active login_active
    FROM wf_employee_master e JOIN wf_staff a ON a.username=e.username
    WHERE a.id=? AND e.active=1`,[assignee]);
   if(!emp||!emp.login_active){await conn.rollback();return res.status(409).json({ok:false,message:'Employee login not activated. Create/activate their staff login first.'});}
   let route=null; if(internal){route=await jobRoute(conn,masterId,b.relationshipId||null,m,source);m=route.mobile;} const [[link]]=internal?[[{master_id:masterId}]]:await conn.execute('SELECT master_id FROM wf_master_contacts WHERE mobile=?',[m]);
   if(!link){await conn.rollback();return res.status(409).json({ok:false,message:'Register or link this WhatsApp/mobile contact to Client Master before creating a job.'});}
   if(masterId&&Number(link.master_id)!==masterId){await conn.rollback();return res.status(409).json({ok:false,message:'Selected client does not match the contact linked in Client Master.'});}
   const linkedMasterId=Number(link.master_id);
   if(source){const [[msg]]=await conn.execute("SELECT id FROM whatsapp_messages WHERE id=? AND mobile=? AND direction='inbound'",[source,m]);if(!msg){await conn.rollback();return res.status(400).json({ok:false,message:'Source WhatsApp message does not belong to this client.'});}}
   const [[existing]]=await conn.execute('SELECT mobile FROM wf_clients WHERE mobile=?',[m]);
   if(m&&!existing){
    let clientName='';
    if(linkedMasterId){const [[cm]]=await conn.execute('SELECT client_name FROM wf_master_clients WHERE id=?',[linkedMasterId]);clientName=cm?.client_name||'';}
    if(!clientName){await conn.rollback();return res.status(409).json({ok:false,message:'Register or link the customer in Client Master before creating a job.'});}
    await conn.execute('INSERT INTO wf_clients(mobile,client_name) VALUES (?,?)',[m,clientName]);
   }
   const [caseResult]=await conn.execute(`INSERT INTO wf_cases(mobile,title,service,reference_no,assigned_to,stage,next_action,followup_date)
    VALUES(?,?,?,?,?,'ASSIGNED',?,?)`,[m,title,service,reference,emp.employee_name,desc.slice(0,500),follow]);
   const caseId=caseResult.insertId;
   const [taskResult]=await conn.execute('INSERT INTO wf_tasks(case_id,task_text,assigned_to,due_date,status) VALUES (?,?,?,?,\'PENDING\')',[caseId,title,emp.username,due]);
   const taskId=taskResult.insertId;
   await conn.execute(`INSERT INTO wf_task_workflow(task_id,assignee_id,priority,current_status,source_message_id,instructions,updated_by)
     VALUES (?,?,?,'ASSIGNED',?,?,?)`,[taskId,assignee,priority,source,desc,req.wfUser.username]);
   await conn.execute(`INSERT INTO wf_task_events(task_id,actor_id,action,to_status,comment)
      VALUES (?,?,'CREATE','ASSIGNED',?)`,[taskId,req.wfUser.id||null,desc]);
   await conn.execute(`INSERT INTO wf_job_details(case_id,client_master_id,period_label,description,priority,assigned_staff_id,source_message_id,job_due_date,next_followup_date,internal_remarks,created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,[caseId,linkedMasterId,period,desc,priority,assignee,source,due,follow,remarks,req.wfUser.username]);
   if(route)await saveJobRoute(conn,caseId,linkedMasterId,route);
   const jobCode='WF-JOB-'+String(caseId).padStart(6,'0');
   await conn.execute('UPDATE wf_job_details SET job_code=? WHERE case_id=?',[jobCode,caseId]);
   await conn.execute(`INSERT INTO wf_job_history(case_id,mobile,actor_name,action,title,service,stage,assigned_to,note)
    VALUES (?,?,?,'CREATED',?,?,'ASSIGNED',?,?)`,[caseId,m,req.wfUser.displayName||req.wfUser.username,title,service,emp.employee_name,desc.slice(0,500)]);
   await conn.execute(`INSERT INTO wf_staff_notifications(staff_id,task_id,kind,title,message)
    VALUES (?,?,'ASSIGNED','New job assigned',?)`,[assignee,taskId,jobCode+' · '+title]);
   await conn.commit();res.status(201).json({ok:true,caseId,taskId,jobCode});
  }catch(e){if(conn)await conn.rollback().catch(()=>{});if(e.status)return res.status(e.status).json({ok:false,message:e.message});if(e?.code==='ER_DUP_ENTRY')return res.status(409).json({ok:false,message:'A duplicate record was detected; refresh before retrying.'});fail(res,e);}finally{conn?.release();}
 });
 app.get(base+'/unified-jobs',auth,async(req,res)=>{
  try{await ensureUnifiedJobs(pool);
   const isEmployee=req.wfUser.role==='EMPLOYEE';const [rows]=isEmployee?
    await pool.execute(`SELECT d.*,c.mobile,c.title,c.service,w.current_status,m.client_name FROM wf_job_details d JOIN wf_cases c ON c.id=d.case_id LEFT JOIN wf_master_clients m ON m.id=d.client_master_id JOIN wf_tasks t ON t.case_id=c.id JOIN wf_task_workflow w ON w.task_id=t.id WHERE w.assignee_id=? ORDER BY d.case_id DESC LIMIT 300`,[req.wfUser.id]):
    await pool.query(`SELECT d.*,c.mobile,c.title,c.service,w.current_status,m.client_name FROM wf_job_details d JOIN wf_cases c ON c.id=d.case_id LEFT JOIN wf_master_clients m ON m.id=d.client_master_id JOIN wf_tasks t ON t.case_id=c.id JOIN wf_task_workflow w ON w.task_id=t.id ORDER BY d.case_id DESC LIMIT 500`);
   res.json({ok:true,rows});
  }catch(e){fail(res,e);}
 });
}
