import {coreFields,coreVersion,normalizePhone,mirrors,identityLock,identityUnlock,registrationFree,primaryPhoneFree} from './wayforward-shared-client.js';
import {ensurePhase3} from './wayforward-phase3.js';
import {jobStage} from './wayforward-job-state.js';
// Wayforward permanent client register. No WhatsApp messages or existing case/task rows are altered.
import { ensurePhase3F } from './wayforward-phase3f.js';
const number=v=>String(v??'').replace(/\D/g,'');
const clean=(v,max)=>String(v??'').trim().slice(0,max);
const validNumber=v=>!v||/^\d{8,15}$/.test(v);
const safeId=v=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
const types=new Set(['INDIVIDUAL','PROPRIETORSHIP','PARTNERSHIP','LLP','COMPANY','TRUST','SOCIETY','OTHER']);
const sourceTypes=new Set(['WALK_IN','PHONE','REFERRAL','WHATSAPP','OTHER']);
let schemaReady;
async function ensure(pool){
 if(!schemaReady)schemaReady=(async()=>{
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_master_clients (
   id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
   client_code VARCHAR(24) UNIQUE NULL,
   client_name VARCHAR(160) NOT NULL,
   client_type VARCHAR(32) NOT NULL DEFAULT 'INDIVIDUAL',
   primary_mobile VARCHAR(24) NOT NULL DEFAULT '',
   email VARCHAR(190) NOT NULL DEFAULT '',
   address VARCHAR(600) NOT NULL DEFAULT '',
   pan VARCHAR(10) NULL,
   gstin VARCHAR(15) NULL,
   tan VARCHAR(10) NULL,
   acquisition_source VARCHAR(24) NOT NULL DEFAULT 'OTHER',
   remarks VARCHAR(700) NOT NULL DEFAULT '',
   created_by VARCHAR(100) NOT NULL,
   updated_by VARCHAR(100) NOT NULL,
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
   UNIQUE KEY uq_wfm_pan(pan),UNIQUE KEY uq_wfm_gstin(gstin),
   KEY idx_wfm_name(client_name), KEY idx_wfm_phone(primary_mobile)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_master_contacts (
   id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
   master_id BIGINT UNSIGNED NOT NULL,
   mobile VARCHAR(24) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
   linked_by VARCHAR(100) NOT NULL,
   linked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   UNIQUE KEY uq_wfm_contact_mobile(mobile),KEY idx_wfm_contact_master(master_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wf_master_audit (
   id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
   master_id BIGINT UNSIGNED NOT NULL,
   action VARCHAR(32) NOT NULL,
   mobile VARCHAR(24) NOT NULL DEFAULT '',
   actor VARCHAR(100) NOT NULL,
   details VARCHAR(500) NOT NULL DEFAULT '',
   created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
   KEY idx_wfm_audit_master(master_id,id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
 })().catch(e=>{schemaReady=null;throw e;});
 return schemaReady;
}
const actor=req=>clean(req.wfUser?.displayName||req.wfUser?.username||'Admin',100);
const fail=(res,e,msg)=>{console.error('[WF Master]',msg,e?.message);if(e?.status)return res.status(e.status).json({ok:false,message:e.message});if(e?.code==='ER_DUP_ENTRY')return res.status(409).json({ok:false,message:'Duplicate PAN, GSTIN or WhatsApp number. Search Client Master and link the existing record.'});res.status(500).json({ok:false,message:msg});};
const readForm=body=>{
 const b=body||{},mobile=normalizePhone(b.mobile),name=clean(b.name,160),clientType=clean(b.clientType||'INDIVIDUAL',32).toUpperCase(),
 email=clean(b.email,190),address=clean(b.address,600),pan=clean(b.pan,10).toUpperCase(),gstin=clean(b.gstin,15).toUpperCase(),tan=clean(b.tan,10).toUpperCase(),
 source=clean(b.source||'OTHER',24).toUpperCase(),remarks=clean(b.remarks,700);
 if(!name||!validNumber(mobile)||!clientType||!sourceTypes.has(source))throw Error('Enter a name, valid optional mobile, client type and source.');
 if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error('Enter a valid email address.');
 if(pan&&!/^[A-Z]{5}\d{4}[A-Z]$/.test(pan))throw Error('PAN must have the correct 10-character format.');
 if(gstin&&!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(gstin))throw Error('GSTIN format is invalid.');
 if(tan&&!/^[A-Z]{4}\d{5}[A-Z]$/.test(tan))throw Error('TAN format is invalid.');
 return {mobile,name,clientType,email,address,pan,gstin,tan,source,remarks};
};
export function installWayforwardMaster(app,pool,originGuard){
 const base='/api/wayforward/master';
 const signed=(req,res,next)=>req.wfUser?next():res.status(401).json({ok:false,message:'Please sign in.'});
 const admin=(req,res,next)=>req.wfUser?.role==='ADMIN'?next():res.status(403).json({ok:false,message:'Only Admin can register or link client masters.'});
 app.get(base+'/clients',signed,async(req,res)=>{
  try{await ensure(pool);const offset=Math.max(0,Math.min(10000000,Number.parseInt(req.query?.offset,10)||0));const [rows]=await pool.query(`SELECT c.*, (SELECT GROUP_CONCAT(n.mobile ORDER BY n.id SEPARATOR ',') FROM wf_master_contacts n WHERE n.master_id=c.id) linked_mobiles,
     (SELECT COUNT(*) FROM wf_master_contacts n WHERE n.master_id=c.id) contact_count
     FROM wf_master_clients c ORDER BY c.id DESC LIMIT 1500 OFFSET ?`,[offset]);res.json({ok:true,nextOffset:rows.length===1500?offset+1500:null,rows:req.wfUser?.role==='ADMIN'?rows.map(r=>({...r,core_version:coreVersion(r)})):rows.map(r=>({id:r.id,client_code:r.client_code,client_name:r.client_name,client_type:r.client_type,primary_mobile:r.primary_mobile,linked_mobiles:r.linked_mobiles,contact_count:r.contact_count}))});}
  catch(e){fail(res,e,'Cannot load Client Master.');}
 });
 app.get(base+'/record/:id',signed,async(req,res)=>{
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({ok:false,message:'Invalid client ID.'});
  try{await ensure(pool);const [[r]]=await pool.execute(`SELECT c.*, (SELECT GROUP_CONCAT(n.mobile ORDER BY n.id SEPARATOR ',') FROM wf_master_contacts n WHERE n.master_id=c.id) linked_mobiles FROM wf_master_clients c WHERE c.id=?`,[id]);
   res.json({ok:true,client:!r?null:req.wfUser?.role==='ADMIN'?{...r,core_version:coreVersion(r)}:{id:r.id,client_code:r.client_code,client_name:r.client_name,client_type:r.client_type,primary_mobile:r.primary_mobile,linked_mobiles:r.linked_mobiles}});
  }catch(e){fail(res,e,'Cannot load selected Client Master.');}
 });
 app.get(base+'/lookup/:mobile',signed,async(req,res)=>{
  const mobile=number(req.params.mobile);if(!/^\d{8,15}$/.test(mobile))return res.status(400).json({ok:false,message:'Invalid WhatsApp mobile.'});
  try{await ensure(pool);
   const [[link]]=await pool.execute(`SELECT c.*, (SELECT GROUP_CONCAT(k.mobile ORDER BY k.id SEPARATOR ',') FROM wf_master_contacts k WHERE k.master_id=c.id) linked_mobiles FROM wf_master_contacts n JOIN wf_master_clients c ON c.id=n.master_id WHERE n.mobile=?`,[mobile]);
   const [[legacy]]=await pool.execute('SELECT client_name FROM wf_clients WHERE mobile=?',[mobile]);
   res.json({ok:true,client:!link?null:req.wfUser?.role==='ADMIN'?{...link,core_version:coreVersion(link)}:{id:link.id,client_code:link.client_code,client_name:link.client_name,client_type:link.client_type},legacyName:legacy?.client_name||''});
  }catch(e){fail(res,e,'Cannot look up WhatsApp contact.');}
 });
 app.get(base+'/jobs/:id',signed,async(req,res)=>{
  const id=safeId(req.params.id);if(!id)return res.status(400).json({ok:false,message:'Invalid Client Master ID.'});
  try{await ensure(pool);
   await ensurePhase3(pool);
      const [cases]=await pool.execute(`SELECT k.id,k.mobile,k.title,k.service,${jobStage('k')} stage,k.assigned_to,k.followup_date,k.created_at,
      (SELECT COUNT(*) FROM wf_tasks t WHERE t.case_id=k.id AND t.status NOT IN ('COMPLETED','CANCELLED')) open_tasks
      FROM wf_cases k LEFT JOIN wf_job_details d ON d.case_id=k.id LEFT JOIN wf_master_contacts n ON n.mobile=k.mobile WHERE COALESCE(d.client_master_id,n.master_id)=? AND (k.mobile<>'' OR ?=1) ORDER BY k.id DESC LIMIT 200`,[id,req.wfUser.role==='ADMIN'?1:0]);
   const [history]=await pool.execute(`SELECT h.action,h.title,h.stage,h.actor_name,h.created_at
      FROM wf_job_history h LEFT JOIN wf_job_details d ON d.case_id=h.case_id LEFT JOIN wf_master_contacts n ON n.mobile=h.mobile WHERE COALESCE(d.client_master_id,n.master_id)=? AND (h.mobile<>'' OR ?=1) ORDER BY h.id DESC LIMIT 40`,[id,req.wfUser.role==='ADMIN'?1:0]);
   res.json({ok:true,cases,history});
  }catch(e){fail(res,e,'Cannot load linked job history.');}
 });
 app.get(base+'/audit/:id',signed,async(req,res)=>{
  const id=safeId(req.params.id);if(!id)return res.status(400).json({ok:false,message:'Invalid client ID.'});
  try{await ensure(pool);const [rows]=await pool.execute('SELECT action,mobile,actor,details,created_at FROM wf_master_audit WHERE master_id=? ORDER BY id DESC LIMIT 100',[id]);res.json({ok:true,rows});}
  catch(e){fail(res,e,'Cannot load client audit.');}
 });
 app.post(base+'/save',originGuard,signed,admin,async(req,res)=>{
  let x;try{x=readForm(req.body);}catch(e){return res.status(400).json({ok:false,message:e.message});}
  const id=req.body?.id?safeId(req.body.id):null;if(req.body?.id&&!id)return res.status(400).json({ok:false,message:'Invalid client ID.'});
  const a=actor(req);let conn;
  try{await ensure(pool);await ensurePhase3F(pool);conn=await pool.getConnection();await identityLock(conn);await conn.beginTransaction();
   if(!types.has(x.clientType)){const [[configured]]=await conn.execute("SELECT id FROM wf_main_masters WHERE kind='CLIENT_TYPE' AND code=? AND active=1",[x.clientType]);if(!configured)throw Object.assign(Error('Select a valid client type'),{status:400});}
   let masterId=id;
   if(id){
    const [[old]]=await conn.execute('SELECT * FROM wf_master_clients WHERE id=? FOR UPDATE',[id]);
    if(!old){await conn.rollback();return res.status(404).json({ok:false,message:'Client Master not found.'});}
    if(req.body.core_version!==coreVersion(old)){await conn.rollback();return res.status(409).json({ok:false,message:'Client changed or editor outdated. Reload the current client before saving.'});}
    if(x.mobile&&x.mobile!==old.primary_mobile){const [[mapped]]=await conn.execute('SELECT master_id FROM wf_master_contacts WHERE mobile=? FOR UPDATE',[x.mobile]);if(!mapped||String(mapped.master_id)!==String(id)){await conn.rollback();return res.status(409).json({ok:false,message:'Link and verify this number to the client before setting it as primary.'});}}
    if(x.mobile!==old.primary_mobile)await primaryPhoneFree(conn,id,x.mobile);
    for(const [kind,value] of [['PAN',x.pan],['GSTIN',x.gstin],['TAN',x.tan]])if(value!==String(old[kind.toLowerCase()]||''))await registrationFree(conn,id,kind,value);
    const [previousProfiles]=await conn.execute('SELECT n.mobile,w.client_name,p.client_type,p.email,p.address FROM wf_master_contacts n LEFT JOIN wf_clients w ON w.mobile=n.mobile LEFT JOIN wf_client_profile_details p ON p.mobile=n.mobile WHERE n.master_id=?',[id]);
    if(previousProfiles.some(p=>p.email!=null&&(String(p.email)!==String(old.email||'')||String(p.address)!==String(old.address||'')||String(p.client_type)!==String(old.client_type)))&&!req.body.confirmMirrorReconcile){await conn.rollback();return res.status(409).json({ok:false,code:'LEGACY_PROFILE',message:'Linked legacy profile values differ from the permanent master. Confirm reconciliation to your entered values; prior legacy values will be archived in the audit.'});}
    const [r]=await conn.execute(`UPDATE wf_master_clients SET client_name=?,client_type=?,primary_mobile=?,email=?,address=?,pan=?,gstin=?,tan=?,acquisition_source=?,remarks=?,updated_by=? WHERE id=?`,
     [x.name,x.clientType,x.mobile,x.email,x.address,x.pan||null,x.gstin||null,x.tan||null,x.source,x.remarks,a,id]);
    const [[savedCore]]=await conn.execute('SELECT * FROM wf_master_clients WHERE id=?',[id]);
    const changes=coreFields.filter(k=>String(old[k]??'')!==String(savedCore[k]??'')).map(k=>({field:k,before:old[k]??null,after:savedCore[k]??null}));
    await conn.execute('INSERT INTO wf_main_client_audit(client_id,actor,action,details) VALUES(?,?,?,?)',[id,a,'CORE_BEFORE',JSON.stringify({...old,changes})]);
    
   }else{
    await primaryPhoneFree(conn,0,x.mobile);for(const [kind,value] of [['PAN',x.pan],['GSTIN',x.gstin],['TAN',x.tan]])await registrationFree(conn,0,kind,value);
    const [r]=await conn.execute(`INSERT INTO wf_master_clients(client_name,client_type,primary_mobile,email,address,pan,gstin,tan,acquisition_source,remarks,created_by,updated_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,[x.name,x.clientType,x.mobile,x.email,x.address,x.pan||null,x.gstin||null,x.tan||null,x.source,x.remarks,a,a]);
    masterId=r.insertId;
    await conn.execute('UPDATE wf_master_clients SET client_code=? WHERE id=?',['WF-'+String(masterId).padStart(6,'0'),masterId]);
   }
   if(x.mobile){
    const [[bound]]=await conn.execute('SELECT master_id FROM wf_master_contacts WHERE mobile=? FOR UPDATE',[x.mobile]);
    if(bound&&Number(bound.master_id)!==Number(masterId)){await conn.rollback();return res.status(409).json({ok:false,message:'This mobile is linked to another Client Master. Use that existing client instead.'});}
    const [[legacy]]=await conn.execute('SELECT client_name FROM wf_clients WHERE mobile=? FOR UPDATE',[x.mobile]);
    if(!bound&&legacy?.client_name&&legacy.client_name.toLowerCase()!==x.name.toLowerCase()&&!req.body?.confirmNameConflict){await conn.rollback();return res.status(409).json({ok:false,code:'LEGACY_NAME',message:`This mobile already has client name "${legacy.client_name}". Verify ownership before updating it.`});}
    if(!bound&&!id)await conn.execute('INSERT INTO wf_master_contacts(master_id,mobile,linked_by) VALUES (?,?,?)',[masterId,x.mobile,a]);

   }
   await mirrors(conn,masterId,a);
   await conn.execute('INSERT INTO wf_master_audit(master_id,action,mobile,actor,details) VALUES (?,?,?,?,?)',[masterId,id?'UPDATED':'CREATED',x.mobile,a,'Client Master saved']);
   await conn.commit();res.json({ok:true,id:masterId,mobile:x.mobile});
  }catch(e){if(conn)await conn.rollback().catch(()=>{});fail(res,e,'Could not save Client Master.');}finally{await identityUnlock(conn);conn?.release();}
 });
 app.post(base+'/link',originGuard,signed,admin,async(req,res)=>{
  const id=safeId(req.body?.masterId),mobile=normalizePhone(req.body?.mobile),a=actor(req);
  if(!id||!/^\d{8,15}$/.test(mobile))return res.status(400).json({ok:false,message:'Select an existing client and valid WhatsApp number.'});
  let conn;try{await ensure(pool);await ensurePhase3F(pool);conn=await pool.getConnection();await identityLock(conn);await conn.beginTransaction();
   const [[master]]=await conn.execute('SELECT * FROM wf_master_clients WHERE id=? FOR UPDATE',[id]);
   if(!master){await conn.rollback();return res.status(404).json({ok:false,message:'Client Master not found.'});}
   const [[bound]]=await conn.execute('SELECT master_id FROM wf_master_contacts WHERE mobile=? FOR UPDATE',[mobile]);
   if(bound&&Number(bound.master_id)!==id){await conn.rollback();return res.status(409).json({ok:false,message:'Number is already linked to another client. No change made.'});}
   const [[legacy]]=await conn.execute('SELECT client_name FROM wf_clients WHERE mobile=? FOR UPDATE',[mobile]);
   if(legacy?.client_name&&legacy.client_name.toLowerCase()!==master.client_name.toLowerCase()&&!req.body?.confirmNameConflict){await conn.rollback();return res.status(409).json({ok:false,code:'LEGACY_NAME',message:`Existing conversation has name "${legacy.client_name}". Confirm the person/business identity before linking.`});}
   await primaryPhoneFree(conn,id,mobile);
   if(!bound)await conn.execute('INSERT INTO wf_master_contacts(master_id,mobile,linked_by) VALUES (?,?,?)',[id,mobile,a]);
   if(!master.primary_mobile)await conn.execute('UPDATE wf_master_clients SET primary_mobile=? WHERE id=?',[mobile,id]);
   await conn.execute('INSERT INTO wf_clients(mobile,client_name) VALUES (?,?) ON DUPLICATE KEY UPDATE client_name=VALUES(client_name)',[mobile,master.client_name]);
   await conn.execute('INSERT INTO wf_client_profile_details(mobile,client_type,email,address,updated_by) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE updated_by=VALUES(updated_by)',[mobile,master.client_type,master.email,master.address,a]);
   await conn.execute('INSERT INTO wf_master_audit(master_id,action,mobile,actor,details) VALUES (?,?,?,?,?)',[id,bound?'LINK_CONFIRMED':'LINKED',mobile,a,'WhatsApp contact linked by Admin']);
   await conn.commit();res.json({ok:true,id,mobile});
  }catch(e){if(conn)await conn.rollback().catch(()=>{});fail(res,e,'Could not link WhatsApp number.');}finally{await identityUnlock(conn);conn?.release();}
 });
}
