import {coreVersion} from './wayforward-shared-client.js';
import {ensurePhase3} from './wayforward-phase3.js';
import {jobStage} from './wayforward-job-state.js';
// Phase 3F: permanent client details, aggregated job history and authenticated message-view audit.
// Imported by wayforward-crm.js; never accesses textile inventory or modifies existing rows.
const mobileOf = v => String(v ?? '').replace(/\D/g, '');
const isMobile = v => /^\d{8,15}$/.test(v);
const readId = v => Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null;
let schemaPromise;
async function ensureSchema(pool) {
  if (!schemaPromise) schemaPromise = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS wf_client_profile_details (
      mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY,
      client_type VARCHAR(32) NOT NULL DEFAULT 'INDIVIDUAL',
      email VARCHAR(190) NOT NULL DEFAULT '',
      address VARCHAR(600) NOT NULL DEFAULT '',
      updated_by VARCHAR(100) NOT NULL DEFAULT '',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await pool.query(`CREATE TABLE IF NOT EXISTS wf_job_history (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      case_id BIGINT UNSIGNED NOT NULL,
      mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
      actor_name VARCHAR(100) NOT NULL,
      action VARCHAR(25) NOT NULL,
      title VARCHAR(180) NOT NULL,
      service VARCHAR(80) NOT NULL,
      stage VARCHAR(32) NOT NULL,
      assigned_to VARCHAR(100) NOT NULL DEFAULT '',
      note VARCHAR(500) NOT NULL DEFAULT '',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_wfjh_mobile (mobile,id),
      KEY idx_wfjh_case (case_id,id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await pool.query(`CREATE TABLE IF NOT EXISTS wf_message_read_audit (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      message_id BIGINT UNSIGNED NOT NULL,
      mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
      staff_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
      staff_name VARCHAR(100) NOT NULL,
      first_viewed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_wf_message_staff (message_id,staff_id),
      KEY idx_wf_message_audit (mobile,message_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  })().catch(e => { schemaPromise = null; throw e; });
  return schemaPromise;
}
export const ensurePhase3F = ensureSchema;
export function installWayforwardPhase3F(app, pool, originGuard) {
  const base = '/api/wayforward/phase3';
  const auth = (req, res, next) => req.wfUser ? next() : res.status(401).json({ok:false,message:'Sign in first.'});
  const admin = (req,res,next) => req.wfUser?.role === 'ADMIN' ? next() : res.status(403).json({ok:false,message:'Admin role required.'});
  const fault = (res,e) => {console.error('[Wayforward Phase3F]',e);res.status(500).json({ok:false,message:'Client history request failed. Check server logs.'});};
  // Only logs messages actually supplied by the browser's visibility observer; server verifies ownership/direction.
  app.post(base+'/message-view',originGuard,auth,async(req,res) => {
    const mobile = mobileOf(req.body?.mobile);
    const ids = [...new Set((Array.isArray(req.body?.messageIds)?req.body.messageIds:[]).map(readId).filter(Boolean))].slice(0,60);
    if(!isMobile(mobile)||!ids.length)return res.status(400).json({ok:false,message:'Choose a valid incoming message.'});
    try {
      await ensureSchema(pool);
      const placeholders=ids.map(()=>'?').join(',');
      const [valid] = await pool.query(`SELECT id FROM whatsapp_messages WHERE mobile=? AND direction='inbound' AND id IN (${placeholders})`,[mobile,...ids]);
      const staffId=Number(req.wfUser.id)||0;
      const staffName=String(req.wfUser.displayName||req.wfUser.username||'Admin (shared key)').slice(0,100);
      for(const row of valid){
        await pool.execute('INSERT IGNORE INTO wf_message_read_audit(message_id,mobile,staff_id,staff_name) VALUES (?,?,?,?)',[row.id,mobile,staffId,staffName]);
      }
      res.json({ok:true,recorded:valid.length});
    } catch(e){fault(res,e);}
  });
  app.get(base+'/message-readers/:mobile',auth,async(req,res)=>{
    const mobile=mobileOf(req.params.mobile);
    if(!isMobile(mobile))return res.status(400).json({ok:false,message:'Invalid mobile.'});
    try {await ensureSchema(pool);
      const [rows]=await pool.execute(`SELECT a.message_id,a.staff_id,a.staff_name,a.first_viewed_at
        FROM wf_message_read_audit a JOIN whatsapp_messages m ON m.id=a.message_id AND m.mobile=a.mobile
        WHERE a.mobile=? AND m.direction='inbound' ORDER BY a.message_id DESC,a.first_viewed_at ASC LIMIT 800`,[mobile]);
      res.json({ok:true,rows});
    }catch(e){fault(res,e);}
  });
  app.get(base+'/client-history/:mobile',auth,async(req,res)=>{
    const mobile=mobileOf(req.params.mobile);
    if(!isMobile(mobile))return res.status(400).json({ok:false,message:'Invalid mobile.'});
    try {await ensureSchema(pool);
      const [[client]]=await pool.execute('SELECT mobile,client_name,created_at,conversation_state FROM wf_clients WHERE mobile=?',[mobile]);
      const [[legacyDetail]]=await pool.execute('SELECT client_type,email,address,updated_at FROM wf_client_profile_details WHERE mobile=?',[mobile]);
      const [[master]]=await pool.execute('SELECT c.* FROM wf_master_clients c JOIN wf_master_contacts n ON n.master_id=c.id WHERE n.mobile=?',[mobile]);
      const detail=master?{client_type:master.client_type,email:master.email,address:master.address,updated_at:master.updated_at}:legacyDetail; if(master&&client)client.client_name=master.client_name;
      await ensurePhase3(pool);
      const [cases]=await pool.execute(`SELECT c.id,c.title,c.service,c.reference_no,c.assigned_to,${jobStage('c')} stage,c.next_action,c.followup_date,c.created_at,c.updated_at
       FROM wf_cases c WHERE c.mobile=? ORDER BY id DESC LIMIT 500`,[mobile]);
      const [tasks]=await pool.execute(`SELECT t.id,t.case_id,t.task_text,t.assigned_to,t.status,t.due_date,t.created_at,t.completed_at,
        w.current_status,w.priority,w.updated_at AS workflow_updated_at,w.source_message_id,
        s.display_name AS employee_name
       FROM wf_tasks t JOIN wf_cases c ON c.id=t.case_id
       LEFT JOIN wf_task_workflow w ON w.task_id=t.id
       LEFT JOIN wf_staff s ON s.id=w.assignee_id WHERE c.mobile=? ORDER BY t.id DESC LIMIT 1000`,[mobile]);
      const [events]=await pool.execute(`SELECT e.task_id,e.action,e.to_status,e.comment,e.created_at,s.display_name AS actor_name
        FROM wf_task_events e JOIN wf_tasks t ON t.id=e.task_id JOIN wf_cases c ON c.id=t.case_id
        LEFT JOIN wf_staff s ON s.id=e.actor_id WHERE c.mobile=? ORDER BY e.id DESC LIMIT 200`,[mobile]);
      const [jobHistory]=await pool.execute(`SELECT case_id,actor_name,action,title,service,stage,assigned_to,note,created_at
        FROM wf_job_history WHERE mobile=? ORDER BY id DESC LIMIT 300`,[mobile]);
      res.json({ok:true,client:client||{mobile,client_name:''},details:detail||{},master:master?{id:master.id,client_code:master.client_code,client_name:master.client_name,primary_mobile:master.primary_mobile,...(req.wfUser.role==='ADMIN'?{pan:master.pan,gstin:master.gstin,tan:master.tan,remarks:master.remarks,core_version:coreVersion(master)}:{})}:null,cases,tasks,events,jobHistory});
    }catch(e){fault(res,e);}
  });
  app.post(base+'/client-profile',originGuard,auth,admin,async(req,res)=>{
    res.status(409).json({ok:false,message:'Use the current Shared Client Master editor to register or update the permanent client. Refresh the frontend.'});
  });
}
