// Phase 4A. Fixed SQL aliases supplied only by application code.
export const approvedJob = a => `EXISTS (SELECT 1 FROM wf_tasks jt JOIN wf_task_workflow jw ON jw.task_id=jt.id WHERE jt.case_id=${a}.id AND jw.current_status='COMPLETED') AND NOT EXISTS (SELECT 1 FROM wf_tasks jt LEFT JOIN wf_task_workflow jw ON jw.task_id=jt.id WHERE jt.case_id=${a}.id AND (jw.current_status IS NULL OR jw.current_status NOT IN ('COMPLETED','CANCELLED')))`;
export const jobStage = a => {
 const has = condition => `EXISTS (SELECT 1 FROM wf_tasks jt JOIN wf_task_workflow jw ON jw.task_id=jt.id WHERE jt.case_id=${a}.id ${condition?'AND '+condition:''})`;
 return `(CASE WHEN NOT ${has('')} THEN ${a}.stage WHEN ${approvedJob(a)} THEN 'COMPLETED' WHEN ${has("jw.current_status IN ('ACKNOWLEDGED','IN_PROGRESS','REOPENED')")} THEN 'IN_PROGRESS' WHEN ${has("jw.current_status='WAITING_CLIENT'")} THEN 'WAITING_CLIENT' WHEN ${has("jw.current_status='ASSIGNED'")} THEN 'ASSIGNED' WHEN ${has("jw.current_status='SUBMITTED_REVIEW'")} THEN 'SUBMITTED_REVIEW' WHEN NOT EXISTS (SELECT 1 FROM wf_tasks jt LEFT JOIN wf_task_workflow jw ON jw.task_id=jt.id WHERE jt.case_id=${a}.id AND (jw.current_status IS NULL OR jw.current_status<>'CANCELLED')) THEN 'CANCELLED' ELSE 'IN_PROGRESS' END)`;
};
export async function lockJobForTask(conn,id){
 const [[t]]=await conn.execute('SELECT case_id FROM wf_tasks WHERE id=?',[id]);
 if(!t)return null;
 const [[c]]=await conn.execute('SELECT id FROM wf_cases WHERE id=? FOR UPDATE',[t.case_id]);return c?.id||null;
}
export async function billedJob(conn,caseId){const [[r]]=await conn.execute('SELECT bill_id FROM wf_bill_jobs WHERE case_id=? FOR UPDATE',[caseId]);return !!r;}
