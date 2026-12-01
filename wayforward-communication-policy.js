// Shared fail-closed policy for mapped direct-client conversations.
export async function communicationScope(pool,user,mobile,clientId=null,{legacy=false}={}){
 if(!user||!/^\d{8,15}$/.test(String(mobile)))return false;
 const [links]=await pool.execute('SELECT master_id FROM wf_master_contacts WHERE mobile=?',[mobile]);
 if(!links.length)return legacy&&user.role==='ADMIN'&&clientId==null;
 if(links.length!==1||clientId!=null&&String(links[0].master_id)!==String(clientId))return false;
 const cid=links[0].master_id;
 const [[p]]=await pool.execute('SELECT COUNT(*) n FROM wf_main_partner_clients WHERE client_id=? AND active=1',[cid]);
 if(Number(p.n)>0)return false;
 if(user.role==='ADMIN')return true;
 const [[t]]=await pool.execute("SELECT t.id FROM wf_job_details d JOIN wf_cases c ON c.id=d.case_id JOIN wf_tasks t ON t.case_id=d.case_id JOIN wf_task_workflow w ON w.task_id=t.id WHERE d.client_master_id=? AND c.mobile=? AND w.assignee_id=? AND w.current_status NOT IN ('COMPLETED','CANCELLED') LIMIT 1",[cid,mobile,user.id]);
 return !!t;
}
export async function attachmentScope(pool,user,mediaId){
 if(user.role==='ADMIN')return true;
 const [[m]]=await pool.execute('SELECT mobile,case_id FROM wf_media4d WHERE id=?',[mediaId]);if(!m||!await communicationScope(pool,user,m.mobile))return false;
 const [files]=await pool.execute("SELECT case_id FROM wf_main_document_files WHERE media_id=? AND verification<>'DELETED'",[mediaId]);
 const jobs=files.length?files.map(f=>f.case_id):[m.case_id];
 for(const j of jobs){if(!j)return false;const [[t]]=await pool.execute("SELECT t.id FROM wf_tasks t JOIN wf_task_workflow w ON w.task_id=t.id WHERE t.case_id=? AND w.assignee_id=? AND w.current_status NOT IN ('COMPLETED','CANCELLED') LIMIT 1",[j,user.id]);if(!t)return false;}
 return true;
}
