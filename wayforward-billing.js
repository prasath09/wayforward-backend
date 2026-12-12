import {installCollections,ensureCollections} from './wayforward-billing-collections.js';
import {ensure4D} from './wayforward-phase4d.js';
import {createHash} from 'node:crypto';
import {metaMessageFetch,traceFullWebhook,traceFullScreen} from './wayforward-meta-full-trace.js';
import {recipientAllowed,recipientError,windowOpen} from './wayforward-messaging-mode.js';
import {ensure4C,recordReply} from './wayforward-phase4c.js';
import {approvedJob} from './wayforward-job-state.js';
// Phase 4H: optional-client, optional-job draft billing; sending still enforces recipient and positive amount.
import { randomBytes } from 'node:crypto';
const base='/api/wayforward/phase3/billing';
const day=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const id=v=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
const text=(v,n)=>String(v??'').trim().slice(0,n);
const money=v=>String(v??'').trim()===''?0:/^\d{1,8}(\.\d{1,2})?$/.test(String(v??''))?Math.round(Number(v)*100):null;
const date=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'')&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const admin=r=>r.wfUser.role==='ADMIN';
const bad=(message,status=400)=>Object.assign(new Error(message),{status});
const env=k=>String(process.env[k]||'').trim();
let setup;
async function ensure(pool){if(!setup)setup=(async()=>{
 await pool.query(`CREATE TABLE IF NOT EXISTS wf_bills (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,master_id BIGINT UNSIGNED NULL,mobile VARCHAR(24) NULL,invoice_no VARCHAR(100) NOT NULL UNIQUE,bill_date DATE NOT NULL,due_date DATE NOT NULL,description VARCHAR(500) NOT NULL,fee_paise BIGINT UNSIGNED NOT NULL,gst_paise BIGINT UNSIGNED NOT NULL,other_paise BIGINT UNSIGNED NOT NULL,total_paise BIGINT UNSIGNED NOT NULL,collector_id BIGINT UNSIGNED NULL,sent_date DATE NULL,next_followup DATE NOT NULL,created_by VARCHAR(100) NOT NULL,created_at DATETIME DEFAULT CURRENT_TIMESTAMP,KEY idx_wfb_collector(collector_id,next_followup)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
 await pool.query(`ALTER TABLE wf_bills MODIFY master_id BIGINT UNSIGNED NULL, MODIFY mobile VARCHAR(24) NULL, MODIFY collector_id BIGINT UNSIGNED NULL`);
 await pool.query(`CREATE TABLE IF NOT EXISTS wf_bill_jobs (bill_id BIGINT UNSIGNED NOT NULL,case_id BIGINT UNSIGNED NOT NULL UNIQUE,PRIMARY KEY(bill_id,case_id)) ENGINE=InnoDB`);
 await pool.query(`CREATE TABLE IF NOT EXISTS wf_payment_receipts (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,bill_id BIGINT UNSIGNED NOT NULL,amount_paise BIGINT UNSIGNED NOT NULL,receipt_date DATE NOT NULL,mode VARCHAR(40) NOT NULL,reference_no VARCHAR(150) NOT NULL,actor VARCHAR(100) NOT NULL,created_at DATETIME DEFAULT CURRENT_TIMESTAMP,KEY idx_wfpr_bill(bill_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
 await pool.query(`CREATE TABLE IF NOT EXISTS wf_payment_followup_logs (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,bill_id BIGINT UNSIGNED NOT NULL,action VARCHAR(35) NOT NULL,actor VARCHAR(100) NOT NULL,followup_day DATE NOT NULL,body_text TEXT NULL,message_id VARCHAR(255) NULL,created_at DATETIME DEFAULT CURRENT_TIMESTAMP,KEY idx_wfpfl_bill(bill_id,followup_day)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
 await pool.query(`CREATE TABLE IF NOT EXISTS wf_bill_attachments (bill_id BIGINT UNSIGNED PRIMARY KEY,filename VARCHAR(160) NOT NULL,pdf MEDIUMBLOB NOT NULL,send_state VARCHAR(24) NOT NULL DEFAULT 'READY',message_id VARCHAR(255) NULL,uploaded_by VARCHAR(100) NOT NULL,uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB`);
 })().catch(e=>{setup=null;throw e;});return setup;}
const balance=async(c,b)=>{const [[p]]=await c.execute('SELECT COALESCE(SUM(amount_paise),0) paid FROM wf_payment_receipts WHERE bill_id=?',[b.id]);return Number(b.total_paise)-Number(p.paid);};
const log=(c,b,r,a,body=null,msg=null)=>c.execute('INSERT INTO wf_payment_followup_logs(bill_id,action,actor,followup_day,body_text,message_id) VALUES (?,?,?,?,?,?)',[b.id,a,r.wfUser.username,day(),body,msg]);
export function installWayforwardBilling(app,pool,auth,origin,testOnly,ensureExisting,approvedTemplates){
 const wrap=fn=>async(r,s)=>{try{await ensureExisting();await ensure(pool);await ensure4C(pool);await fn(r,s);}catch(e){console.error('[WF billing]',e.message);s.status(e.status|| (e.code==='ER_DUP_ENTRY'?409:500)).json({ok:false,message:e.status?e.message:e.code==='ER_DUP_ENTRY'?'Invoice number or job already billed.':'Billing operation failed; check server logs.'});}};
 const tx=async(fn)=>{const c=await pool.getConnection();try{await c.beginTransaction();const v=await fn(c);await c.commit();return v;}catch(e){await c.rollback();throw e;}finally{c.release();}};
 const locked=async(c,r,allowNoCharge=false)=>{const [[b]]=await c.execute("SELECT *,DATE_FORMAT(due_date,'%Y-%m-%d') due_day,DATE_FORMAT(next_followup,'%Y-%m-%d') next_day,DATE_FORMAT(bill_date,'%Y-%m-%d') bill_day FROM wf_bills WHERE id=? FOR UPDATE",[id(r.params.id)]);if(!b||(!admin(r)&&Number(b.collector_id)!==Number(r.wfUser.id)))throw bad('Bill not found or not assigned to you.',404);if(!allowNoCharge){const [[n]]=await c.execute("SELECT id FROM wf_payment_followup_logs WHERE bill_id=? AND action='NO_CHARGE' LIMIT 1",[b.id]);if(n)throw bad('No Charge closure is read-only.',409);}return b;};
 app.get(base,auth,testOnly,wrap(async(r,s)=>{const [rows]=await pool.execute(`SELECT b.*,EXISTS(SELECT 1 FROM wf_payment_followup_logs nl WHERE nl.bill_id=b.id AND nl.action='NO_CHARGE') no_charge,a.filename,a.send_state,a.message_id,wm.delivery_status bill_delivery, (SELECT GROUP_CONCAT(c.title ORDER BY c.id SEPARATOR ", ") FROM wf_bill_jobs bj JOIN wf_cases c ON c.id=bj.case_id WHERE bj.bill_id=b.id) job_names,COALESCE(CONCAT('Partner: ',pm.name),m.client_name,'Manual draft — client not selected') client_name,COALESCE(st.display_name,'Unassigned') collector,COALESCE(p.paid,0) paid_paise, b.total_paise-COALESCE(p.paid,0) balance_paise,DATE_FORMAT(b.bill_date,'%Y-%m-%d') bill_day,DATE_FORMAT(b.due_date,'%Y-%m-%d') due_day,DATE_FORMAT(b.next_followup,'%Y-%m-%d') next_day,DATE_FORMAT(b.sent_date,'%Y-%m-%d') sent_day FROM wf_bills b LEFT JOIN wf_main_bill_parties bp ON bp.bill_id=b.id LEFT JOIN wf_main_masters pm ON pm.id=bp.partner_id LEFT JOIN wf_bill_attachments a ON a.bill_id=b.id LEFT JOIN whatsapp_messages wm ON wm.wa_message_id=a.message_id LEFT JOIN wf_master_clients m ON m.id=b.master_id LEFT JOIN wf_staff st ON st.id=b.collector_id LEFT JOIN (SELECT bill_id,SUM(amount_paise) paid FROM wf_payment_receipts GROUP BY bill_id) p ON p.bill_id=b.id ${admin(r)?'':'WHERE b.collector_id=?'} ORDER BY b.id DESC`,admin(r)?[]:[r.wfUser.id]);s.json({ok:true,rows,today:day(),admin:admin(r)});}));
 app.get(base+'/options',auth,testOnly,wrap(async(r,s)=>{if(!admin(r))throw bad('Admin only.',403);
  const [jobs]=await pool.query(`SELECT c.id,c.title,c.mobile,m.id master_id,m.client_name FROM wf_cases c LEFT JOIN wf_master_contacts l ON l.mobile=c.mobile LEFT JOIN wf_master_clients m ON m.id=l.master_id LEFT JOIN wf_bill_jobs bj ON bj.case_id=c.id WHERE bj.case_id IS NULL AND ${approvedJob('c')} ORDER BY c.id DESC`);
  const [clients]=await pool.query(`SELECT m.id,m.client_name,MIN(l.mobile) mobile,GROUP_CONCAT(DISTINCT l.mobile SEPARATOR ',') contact_mobiles FROM wf_master_clients m LEFT JOIN wf_master_contacts l ON l.master_id=m.id GROUP BY m.id,m.client_name ORDER BY m.client_name`);
  const [staff]=await pool.query('SELECT id,display_name FROM wf_staff WHERE active=1 ORDER BY display_name');s.json({ok:true,jobs,clients,staff});}));
 app.post(base+'/no-charge',origin,auth,testOnly,wrap(async(r,s)=>{if(!admin(r))throw bad('Admin only.',403);const job=id(r.body?.job),reason=text(r.body?.reason,400);if(!job||!reason)throw bad('Select an approved job and enter a reason.');const billId=await tx(async c=>{const [[j]]=await c.execute('SELECT c.id,c.mobile,c.title,l.master_id FROM wf_cases c LEFT JOIN wf_master_contacts l ON l.mobile=c.mobile WHERE c.id=? FOR UPDATE',[job]);if(!j||!j.master_id)throw bad('Job must be linked to a registered client.');const [work]=await c.execute('SELECT w.current_status FROM wf_tasks t LEFT JOIN wf_task_workflow w ON w.task_id=t.id WHERE t.case_id=? FOR UPDATE',[job]);if(!work.some(t=>t.current_status==='COMPLETED')||work.some(t=>!['COMPLETED','CANCELLED'].includes(t.current_status)))throw bad('Job is not approved by Admin.',409);const [[prior]]=await c.execute('SELECT bill_id FROM wf_bill_jobs WHERE case_id=? FOR UPDATE',[job]);if(prior)throw bad('Job is already billed or closed No Charge.',409);const [created]=await c.execute('INSERT INTO wf_bills(master_id,mobile,invoice_no,bill_date,due_date,description,fee_paise,gst_paise,other_paise,total_paise,collector_id,sent_date,next_followup,created_by) VALUES (?,?,?,?,?,?,0,0,0,0,NULL,NULL,?,?)',[j.master_id,j.mobile,'WF-NC-'+job+'-'+randomBytes(4).toString('hex'),day(),day(),('No Charge: '+reason).slice(0,500),day(),r.wfUser.username]);await c.execute('INSERT INTO wf_bill_jobs(bill_id,case_id) VALUES (?,?)',[created.insertId,job]);await log(c,{id:created.insertId},r,'NO_CHARGE',reason);return created.insertId;});s.json({ok:true,id:billId});}));
 app.post(base,origin,auth,testOnly,wrap(async(r,s)=>{if(!admin(r))throw bad('Admin only.',403);
  const x=r.body||{},jobs=[...new Set((Array.isArray(x.jobs)?x.jobs:[]).map(id))],fee=money(x.fee),gst=money(x.gst),other=money(x.other),advance=money(x.advance),total=fee+gst+other;
  const invoice=text(x.invoice,100)||('WF-DRAFT-'+Date.now().toString(36).toUpperCase()+'-'+randomBytes(3).toString('hex').toUpperCase());
  const desc=text(x.description,500)||'Manual draft — service details pending';
  if((x.billDate&&!date(x.billDate))||(x.dueDate&&!date(x.dueDate)))throw bad('Invalid invoice or payment due date.');const billDate=date(x.billDate)?x.billDate:day(),dueDate=date(x.dueDate)?x.dueDate:billDate;
  if(jobs.length>50||jobs.includes(null)||[fee,gst,other,advance].includes(null)||advance>total||dueDate<billDate||billDate>day())throw bad('Invalid amounts, dates or job selection.');
  if(advance>0&&!text(x.advanceMode,40))throw bad('Select payment mode when recording an actual advance.');
  const billId=await tx(async c=>{let master=id(x.client),mobile=null;
    if(!master)throw bad('Select a registered client from Clients & Inbox before creating a bill.');
    const selectionMobile=String(x.selectedMobile||'').replace(/\D/g,'');
    if(!selectionMobile)throw bad('Select a WhatsApp conversation before generating a bill.');
    const [[selectedLink]]=await c.execute('SELECT master_id FROM wf_master_contacts WHERE mobile=?',[selectionMobile]);
    if(!selectedLink||Number(selectedLink.master_id)!==Number(master))throw bad('Selected chat is not linked to the indicated Client Master. Reopen Generate Bill and retry.',409);
    const [[m]]=await c.execute('SELECT id FROM wf_master_clients WHERE id=?',[master]);if(!m)throw bad('Client not found.');
    const [[partnerBill]]=await c.execute("SELECT id FROM wf_main_partner_clients WHERE client_id=? AND active=1 LIMIT 1",[master]);if(partnerBill)throw bad('Use Main CRM internal billing for eligible B2B jobs. Partner-billed engagements require partner billing.',403);
    for(const job of jobs.sort((a,b)=>a-b)){const [[j]]=await c.execute('SELECT c.id,c.mobile,l.master_id FROM wf_cases c LEFT JOIN wf_master_contacts l ON l.mobile=c.mobile WHERE c.id=? FOR UPDATE',[job]);if(!j)throw bad('Linked job was not found.');const [[route]]=await c.execute('SELECT client_id,relationship_id,internal_only FROM wf_main_job_routes WHERE case_id=?',[job]);if(route&&(route.relationship_id||route.internal_only||Number(route.client_id)!==Number(master)))throw bad('Use Main CRM internal billing for this job.',403);if(!j.master_id||Number(master)!==Number(j.master_id))throw bad('Selected job belongs to a different client or is not linked to its Client Master.');const [work]=await c.execute('SELECT w.current_status FROM wf_tasks t LEFT JOIN wf_task_workflow w ON w.task_id=t.id WHERE t.case_id=? FOR UPDATE',[job]);if(!work.some(t=>t.current_status==='COMPLETED')||work.some(t=>!['COMPLETED','CANCELLED'].includes(t.current_status)))throw bad('Job is not approved by Admin or has unfinished linked work.',409);}
    mobile=selectionMobile;
    const collector=id(x.collector);if(collector){const [[staff]]=await c.execute('SELECT id FROM wf_staff WHERE id=? AND active=1',[collector]);if(!staff)throw bad('Select an active collector.');}
    const [result]=await c.execute('INSERT INTO wf_bills(master_id,mobile,invoice_no,bill_date,due_date,description,fee_paise,gst_paise,other_paise,total_paise,collector_id,sent_date,next_followup,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[master,mobile,invoice,billDate,dueDate,desc,fee,gst,other,total,collector,null,day(),r.wfUser.username]);
    for(const job of jobs)await c.execute('INSERT INTO wf_bill_jobs(bill_id,case_id) VALUES (?,?)',[result.insertId,job]);
    if(advance)await c.execute('INSERT INTO wf_payment_receipts(bill_id,amount_paise,receipt_date,mode,reference_no,actor) VALUES (?,?,?,?,?,?)',[result.insertId,advance,billDate,text(x.advanceMode,40),text(x.advanceReference,150),r.wfUser.username]);
    await log(c,{id:result.insertId},r,'BILL_CREATED',master?'Client-linked draft':'Unlinked manual draft');return result.insertId;});s.json({ok:true,id:billId});}));
 app.post(base+'/:id/prepare',origin,auth,testOnly,wrap(async(r,s)=>{if(!admin(r))throw bad('Admin only.',403);
  const x=r.body||{};await tx(async c=>{const b=await locked(c,r);if(b.sent_date)throw bad('Cannot edit a sent bill.',409);const [[internal]]=await c.execute("SELECT id FROM wf_payment_followup_logs WHERE bill_id=? AND action='MAIN_INTERNAL_BILL' LIMIT 1",[b.id]);if(internal)throw bad('Internal bill cannot be edited in legacy draft preparation.',409);
    const [[att]]=await c.execute('SELECT send_state FROM wf_bill_attachments WHERE bill_id=?',[b.id]);if(att&&!['READY','REJECTED'].includes(att.send_state))throw bad('Sending in progress or status uncertain.',409);
    const client=id(x.client),total=money(x.total),description=text(x.description,500);
    const [[linkedJob]]=await c.execute('SELECT case_id FROM wf_bill_jobs WHERE bill_id=? LIMIT 1',[b.id]);if(linkedJob&&Number(client)!==Number(b.master_id))throw bad('Cannot change the client of a job-linked invoice.',409);
    if(client){const [[partner]]=await c.execute('SELECT id FROM wf_main_partner_clients WHERE client_id=? AND active=1 LIMIT 1',[client]);if(partner)throw bad('B2B draft preparation is restricted.',403);}if(total===null)throw bad('Enter a valid amount.');const paid=Number(b.total_paise)-await balance(c,b);if(total<paid)throw bad('Total cannot be less than recorded payments.');
    let mobile=null;if(client){const [[m]]=await c.execute('SELECT id FROM wf_master_clients WHERE id=?',[client]);if(!m)throw bad('Client not found.');const [[contact]]=await c.execute('SELECT mobile FROM wf_master_contacts WHERE master_id=? ORDER BY id LIMIT 1',[client]);mobile=Number(client)===Number(b.master_id)&&b.mobile?b.mobile:contact?.mobile||null;}
    const collector=id(x.collector);if(collector){const [[staff]]=await c.execute('SELECT id FROM wf_staff WHERE id=? AND active=1',[collector]);if(!staff)throw bad('Collector not found.');}
    if(total===Number(b.total_paise))await c.execute('UPDATE wf_bills SET master_id=?,mobile=?,description=?,collector_id=? WHERE id=?',[client,mobile,description||'Manual draft — service details pending',collector,b.id]);
    else await c.execute('UPDATE wf_bills SET master_id=?,mobile=?,description=?,fee_paise=?,gst_paise=0,other_paise=0,total_paise=?,collector_id=? WHERE id=?',[client,mobile,description||'Manual draft — service details pending',total,total,collector,b.id]);
    await c.execute('DELETE FROM wf_bill_attachments WHERE bill_id=? AND filename=? AND send_state IN (\'READY\',\'REJECTED\')',[b.id,`WF-BILL-${b.id}.pdf`]);await log(c,b,r,'BILL_DRAFT_UPDATED');});s.json({ok:true});}));

 const billingCommunicationGuard=async(c,b)=>{const [[internal]]=await c.execute("SELECT id FROM wf_payment_followup_logs WHERE bill_id=? AND action='MAIN_INTERNAL_BILL' LIMIT 1",[b.id]);const [[partner]]=await c.execute('SELECT id FROM wf_main_partner_clients WHERE client_id=? AND active=1 LIMIT 1',[b.master_id]);const [[routed]]=await c.execute('SELECT bj.case_id FROM wf_bill_jobs bj JOIN wf_main_job_routes r ON r.case_id=bj.case_id WHERE bj.bill_id=? AND (r.relationship_id IS NOT NULL OR r.internal_only=1) LIMIT 1',[b.id]);if(internal||partner||routed)throw bad('Internal or B2B bill: WhatsApp sending is restricted.',403);};
 const eligibility=async(c,b)=>{await billingCommunicationGuard(c,b);const [[link]]=await c.execute('SELECT master_id FROM wf_master_contacts WHERE mobile=?',[b.mobile]);if(!link||Number(link.master_id)!==Number(b.master_id))throw bad('Client contact changed.',409);if(!recipientAllowed(b.mobile))throw bad(recipientError(),403);const [[last]]=await c.execute("SELECT MAX(created_at) last_at FROM whatsapp_messages WHERE mobile=? AND direction='inbound'",[b.mobile]);if(!windowOpen(last?.last_at))throw bad('Customer-service window closed.',409);const [[consent]]=await c.execute('SELECT opted_in FROM wf_template_consent WHERE mobile=?',[b.mobile]);if(!Number(consent?.opted_in))throw bad('Record communication consent in Client Profile.',403);const phone=env('WHATSAPP_PHONE_NUMBER_ID'),token=env('WHATSAPP_ACCESS_TOKEN'),version=env('WHATSAPP_GRAPH_VERSION')||'v25.0';if(!/^\d+$/.test(phone)||!token||!/^v\d+\.\d+$/.test(version))throw bad('Meta configuration missing.',503);return {phone,token,version};};
 app.post(base+'/:id/attachment',origin,auth,testOnly,wrap(async(r,s)=>{if(!admin(r))throw bad('Admin only.',403);const raw=String(r.body?.pdf||'');if(raw.length>1400000||! /^[A-Za-z0-9+/]+={0,2}$/.test(raw))throw bad('Select a PDF up to 1 MB.');const pdf=Buffer.from(raw,'base64');if(pdf.length>1048576||pdf.subarray(0,5).toString()!=='%PDF-')throw bad('Invalid PDF or file exceeds 1 MB.');const filename=text(r.body?.filename,160).replace(/[^a-zA-Z0-9_. -]/g,'_');if(!filename.toLowerCase().endsWith('.pdf'))throw bad('PDF filename required.');await tx(async c=>{const b=await locked(c,r);const [[a]]=await c.execute('SELECT send_state FROM wf_bill_attachments WHERE bill_id=?',[b.id]);if(b.sent_date||a&& !['READY','REJECTED'].includes(a.send_state))throw bad('Cannot replace a sent or unresolved attachment.',409);await c.execute("INSERT INTO wf_bill_attachments(bill_id,filename,pdf,uploaded_by) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE filename=VALUES(filename),pdf=VALUES(pdf),uploaded_by=VALUES(uploaded_by),uploaded_at=CURRENT_TIMESTAMP,send_state='READY'",[b.id,filename,pdf,r.wfUser.username]);await log(c,b,r,'BILL_UPLOADED',filename);});s.json({ok:true});}));
 app.get(base+'/:id/attachment',auth,testOnly,wrap(async(r,s)=>{const a=await tx(async c=>{const b=await locked(c,r);const [[a]]=await c.execute('SELECT filename,pdf FROM wf_bill_attachments WHERE bill_id=?',[b.id]);if(!a||!a.filename||!a.pdf?.length)throw bad('No PDF attached to this bill.',404);return a;});s.set('Cache-Control','no-store');s.set('X-Content-Type-Options','nosniff');s.attachment(a.filename).type('application/pdf').send(a.pdf);}));
 app.post(base+'/:id/send-bill',origin,auth,testOnly,wrap(async(r,s)=>{
  if(!admin(r)||r.body?.approved!==true)throw bad('Admin confirmation required.',403);
  const caption=text(r.body?.caption,1024);
  if(!caption)throw bad('Enter the WhatsApp bill message before sending.');
  const reserved=await tx(async c=>{
   const b=await locked(c,r);
   // Reserve a send-state record even if the user chooses text-only delivery.
   // An empty filename and PDF mark that no attachment was requested.
   await c.execute("INSERT IGNORE INTO wf_bill_attachments(bill_id,filename,pdf,uploaded_by,send_state) VALUES (?,?,?,?,'READY')",[b.id,'',Buffer.alloc(0),r.wfUser.username]);
   const [[a]]=await c.execute('SELECT * FROM wf_bill_attachments WHERE bill_id=? FOR UPDATE',[b.id]);
   const [[old]]=a.message_id?await c.execute('SELECT delivery_status FROM whatsapp_messages WHERE wa_message_id=?',[a.message_id]):[[]];
   const failed=old?.delivery_status==='failed';
   if((!['READY','REJECTED'].includes(a.send_state)&&!failed)||(b.sent_date&&!failed))throw bad('Bill already sent or send state unresolved.',409);
   const expectedFile=a.filename||'';
   if(String(r.body?.mobile||'')!==String(b.mobile||'')||Number(r.body?.total)!==Number(b.total_paise)||String(r.body?.filename||'')!==expectedFile)throw bad('Bill changed. Refresh and review.',409);
   if(!b.master_id||!b.mobile||Number(b.total_paise)<=0)throw bad('Link a client with WhatsApp and enter a positive bill amount before sending.',409);
   const withPdf=!!expectedFile;
   if(withPdf&&(a.pdf?.length<5||a.pdf.subarray(0,5).toString()!=='%PDF-'))throw bad('Saved PDF is invalid; upload it again.',409);
   const cfg=await eligibility(c,b);
   await c.execute("UPDATE wf_bill_attachments SET send_state='SENDING',message_id=NULL WHERE bill_id=?",[b.id]);
   if(failed)await c.execute('UPDATE wf_bills SET sent_date=NULL WHERE id=?',[b.id]);
   await log(c,b,r,'BILL_SEND_APPROVED',withPdf?'PDF attached: '+expectedFile:'Text-only bill notice');
   return {b,a,cfg,withPdf};
  });
  const {b,a,cfg,withPdf}=reserved;
  let mid=null,metaId=null,outcome='REJECTED';
  try{
   const root=`https://graph.facebook.com/${cfg.version}/${cfg.phone}`;
   let message;
   if(withPdf){
    await ensure4D(pool);
    const fd=new FormData();
    fd.append('messaging_product','whatsapp');
    fd.append('type','application/pdf');
    fd.append('file',new Blob([a.pdf],{type:'application/pdf'}),a.filename);
    const up=await fetch(root+'/media',{method:'POST',headers:{Authorization:`Bearer ${cfg.token}`},body:fd,signal:AbortSignal.timeout(20000)});
    const uj=await up.json();
    if(up.ok&&/^\d+$/.test(String(uj.id||''))){
     metaId=String(uj.id);
     await tx(async c=>{await locked(c,r);await eligibility(c,b);});
     message={messaging_product:'whatsapp',recipient_type:'individual',to:b.mobile,type:'document',document:{id:uj.id,filename:a.filename,caption}};
    }else{
     outcome=up.status>=500?'SEND_UNCERTAIN':'REJECTED';
    }
   }else{
    await tx(async c=>{await locked(c,r);await eligibility(c,b);});
    message={messaging_product:'whatsapp',recipient_type:'individual',to:b.mobile,type:'text',text:{preview_url:false,body:caption}};
   }
   if(message){
    // A timeout after the request may mean Meta received it; do not retry blindly.
    outcome='SEND_UNCERTAIN';
    const resp=await metaMessageFetch(root+'/messages',{method:'POST',headers:{Authorization:`Bearer ${cfg.token}`,'Content-Type':'application/json'},body:JSON.stringify(message),signal:AbortSignal.timeout(20000)});
    const j=await resp.json();
    mid=resp.ok?j.messages?.[0]?.id:null;
    outcome=mid?'ACCEPTED':resp.ok||resp.status>=500?'SEND_UNCERTAIN':'REJECTED';
   }
  }catch(e){console.error('[WF bill send]',e.message);outcome='SEND_UNCERTAIN';}
  await tx(async c=>{
   await locked(c,r);
   await c.execute('UPDATE wf_bill_attachments SET send_state=?,message_id=? WHERE bill_id=?',[outcome,mid,b.id]);
   await log(c,b,r,'BILL_'+outcome,caption,mid);
   if(mid){
    await c.execute('UPDATE wf_bills SET sent_date=?,next_followup=DATE_ADD(?,INTERVAL 1 DAY) WHERE id=?',[day(),day(),b.id]);
    await c.execute("INSERT INTO whatsapp_messages(wa_message_id,direction,mobile,message_type,body_text,delivery_status) VALUES (?,'outbound',?,?,?,'accepted') ON DUPLICATE KEY UPDATE wa_message_id=wa_message_id",[mid,b.mobile,withPdf?'document':'text',withPdf?a.filename+' — '+caption:caption]);
    await recordReply(c,r.wfUser,b.mobile,mid,'BILL');
    if(withPdf&&metaId){const [[usage]]=await c.query("SELECT COALESCE(SUM(byte_size),0) used FROM wf_media4d WHERE status='READY'");const quota=Math.min(1024,Math.max(10,Number(env('WF_MEDIA_TOTAL_MB'))||100))*1024*1024;const ready=Number(usage.used)+a.pdf.length<=quota;await c.execute('INSERT IGNORE INTO wf_media4d(wa_message_id,mobile,meta_id,filename,mime,status,byte_size,content,sha256) VALUES (?,?,?,?,?,?,?,?,?)',[mid,b.mobile,metaId,a.filename,'application/pdf',ready?'READY':'PENDING',ready?a.pdf.length:null,ready?a.pdf:null,ready?createHash('sha256').update(a.pdf).digest('hex'):null]);}
   }
  });
  s.json({ok:true,outcome,messageId:mid,sendType:withPdf?'document':'text'});
 }));
 app.get(base+'/:id/history',auth,testOnly,wrap(async(r,s)=>{const result=await tx(async c=>{const b=await locked(c,r,true);const [receipts]=await c.execute('SELECT * FROM wf_payment_receipts WHERE bill_id=? ORDER BY id DESC',[b.id]);const [logs]=await c.execute('SELECT * FROM wf_payment_followup_logs WHERE bill_id=? ORDER BY id DESC',[b.id]);return {receipts,logs};});s.json({ok:true,...result});}));
 app.post(base+'/:id/action',origin,auth,testOnly,wrap(async(r,s)=>{const x=r.body||{};await ensureCollections(pool);const receiptId=await tx(async c=>{const b=await locked(c,r),remaining=await balance(c,b);if(['payment','paid'].includes(x.action)){if(!admin(r))throw bad('Only Admin records verified receipts.',403);let requestKey=null,payloadHash=null;if(x.requestId!=null){if(!/^[a-zA-Z0-9-]{16,80}$/.test(String(x.requestId)))throw bad('Invalid payment request ID.');requestKey=createHash('sha256').update(String(b.id)+'|'+String(x.requestId)).digest('hex');payloadHash=createHash('sha256').update(JSON.stringify([x.action,String(x.amount),String(x.date),String(x.mode),String(x.reference||''),String(x.remarks||'')])).digest('hex');const [[previous]]=await c.execute('SELECT receipt_id,payload_hash FROM wf_collection_payment_requests WHERE request_key=?',[requestKey]);if(previous){if(previous.payload_hash!==payloadHash)throw bad('Payment request details changed. Review receipt history.',409);return previous.receipt_id;}}const amount=money(x.amount);if(!amount||amount>remaining||(x.action==='paid'&&amount!==remaining)||!date(x.date)||x.date>day()||!text(x.mode,40))throw bad('Invalid payment or amount exceeds balance.');const reference=text(x.reference,150);if(reference){const [[duplicate]]=await c.execute('SELECT id FROM wf_payment_receipts WHERE bill_id=? AND reference_no=? LIMIT 1',[b.id,reference]);if(duplicate)throw bad('Payment reference already recorded for this bill. Check receipt history.',409);}const [payment]=await c.execute('INSERT INTO wf_payment_receipts(bill_id,amount_paise,receipt_date,mode,reference_no,actor) VALUES (?,?,?,?,?,?)',[b.id,amount,x.date,text(x.mode,40),text(x.reference,150),r.wfUser.username]);await log(c,b,r,amount===remaining?'BILL_PAID':'PAYMENT_RECORDED',String(amount));await collections.receiptData(c,b,payment.insertId);if(requestKey)await c.execute('INSERT INTO wf_collection_payment_requests(request_key,bill_id,receipt_id,actor,payload_hash) VALUES(?,?,?,?,?)',[requestKey,b.id,payment.insertId,r.wfUser.username,payloadHash]);if(text(x.remarks,500))await log(c,b,r,'PAYMENT_REMARKS',`WF-R-${payment.insertId}: ${text(x.remarks,500)}`);await c.execute('UPDATE wf_collection_bill_settings SET verification_pending=0 WHERE bill_id=?',[b.id]);return payment.insertId;}else if(x.action==='sent'){throw bad('Use Upload & Send Bill.');}else if(['defer','promise','call'].includes(x.action)){if(remaining<=0)throw bad('Bill already settled.');if(!date(x.next)||x.next<=day())throw bad('Choose a future follow-up date.');await c.execute('UPDATE wf_bills SET next_followup=? WHERE id=?',[x.next,b.id]);await log(c,b,r,x.action.toUpperCase(),text(x.note,500));}else throw bad('Unknown action.');});s.json({ok:true,receiptId:receiptId||null});}));
 const collections=installCollections(app,pool,{auth,origin,testOnly,wrap,tx,locked,balance,billingCommunicationGuard,approvedTemplates,ensureExisting:async()=>{await ensureExisting();await ensure(pool);await ensure4C(pool);}});
 collections.start();
}
