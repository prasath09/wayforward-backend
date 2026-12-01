import {date} from './wayforward-main-subscriptions.js';
import {istNow} from './wayforward-main-hr.js';
export function monthRange(m){if(!/^\d{4}-\d{2}$/.test(m)||m<'2000-01'||m>'2099-12')throw Object.assign(Error('Invalid month'),{status:400});const start=date(m+'-01'),d=new Date(start+'T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+1);return [start,d.toISOString().slice(0,10)];}
export function installMainPerformance(app,pool){
 app.get('/api/wayforward/main/performance',async(q,r)=>{try{
 const u=q.wfUser;if(!u)return r.status(401).json({ok:false,message:'Sign in first'});
 const all=u.role==='ADMIN'||u.role==='TEAM_LEAD';if(!all&&!(u.id>0))return r.status(403).json({ok:false,message:'Named staff login required'});
 const month=String(q.query.month||istNow().slice(0,7)),[start,end]=monthRange(month),today=istNow().slice(0,10),scope=all?'':' AND s.id=?',args=all?[]:[u.id];
 // Aggregate each source independently to avoid multiplying counts across joins.
 const [rows]=await pool.execute(`SELECT s.id,s.display_name,
 COALESCE(t.pending,0) pending,COALESCE(t.overdue,0) overdue,COALESCE(t.created,0) created,COALESCE(t.completed,0) completed,COALESCE(t.dated,0) dated,COALESCE(t.on_time,0) on_time,
 COALESCE(e.acknowledged,0) acknowledged,COALESCE(e.submitted,0) submitted,COALESCE(e.returned,0) returned,
 COALESCE(a.attendance_days,0) attendance_days,COALESCE(a.worked_seconds,0) worked_seconds,COALESCE(a.open_days,0) open_days,
 COALESCE(f.followups_done,0) followups_done,COALESCE(v.reviews,0) reviews
 FROM wf_staff s
 LEFT JOIN (SELECT w.assignee_id, SUM(w.current_status NOT IN ('COMPLETED','CANCELLED')) pending,SUM(w.current_status NOT IN ('COMPLETED','CANCELLED') AND t.due_date < ?) overdue,
 SUM(t.created_at>=? AND t.created_at<?) created,
 SUM(w.current_status='COMPLETED' AND t.completed_at>=? AND t.completed_at<?) completed,
 SUM(w.current_status='COMPLETED' AND t.completed_at>=? AND t.completed_at<? AND t.due_date IS NOT NULL) dated,
 SUM(w.current_status='COMPLETED' AND t.completed_at>=? AND t.completed_at<? AND DATE(t.completed_at)<=t.due_date) on_time
 FROM wf_tasks t JOIN wf_task_workflow w ON w.task_id=t.id GROUP BY w.assignee_id) t ON t.assignee_id=s.id
 LEFT JOIN (SELECT w.assignee_id,SUM(e.action='ACKNOWLEDGE' AND e.actor_id=w.assignee_id) acknowledged,SUM(e.to_status='SUBMITTED_REVIEW' AND e.actor_id=w.assignee_id) submitted,SUM(e.from_status='SUBMITTED_REVIEW' AND e.to_status='REOPENED') returned FROM wf_task_events e JOIN wf_task_workflow w ON w.task_id=e.task_id WHERE e.created_at>=? AND e.created_at<? GROUP BY w.assignee_id) e ON e.assignee_id=s.id
 LEFT JOIN (SELECT staff_id,COUNT(*) attendance_days,SUM(worked_seconds) worked_seconds,SUM(active_since IS NOT NULL) open_days FROM wf_main_attendance WHERE attendance_day>=? AND attendance_day<? GROUP BY staff_id) a ON a.staff_id=s.id
 LEFT JOIN (SELECT h.actor,COUNT(*) followups_done FROM wf_main_followup_audit h WHERE h.action='DONE' AND h.created_at>=? AND h.created_at<? GROUP BY h.actor) f ON f.actor=s.username
 LEFT JOIN (SELECT reviewer_id,COUNT(*) reviews FROM wf_main_task_controls WHERE reviewed_at>=? AND reviewed_at<? GROUP BY reviewer_id) v ON v.reviewer_id=s.id
 WHERE s.active=1 ${scope} ORDER BY s.display_name,s.id`,[today,start,end,start,end,start,end,start,end,start,end,start,end,start,end,start,end,...args]);
 r.json({ok:true,month,today,rows});
 }catch(e){if(!e.status)console.error('[Performance]',e.code||e.message);r.status(e.status||500).json({ok:false,message:e.status?e.message:'Performance report failed'});}});
}
