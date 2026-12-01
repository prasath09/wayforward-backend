import {seedCatalogue} from './service-catalogue.js';
import {spec,choices} from './master-spec.js';
const base='/api/wayforward/main/masters';
const own=(obj,k)=>Object.hasOwn(obj,k);
const parse=v=>typeof v==='string'?JSON.parse(v):v;
const normalize=r=>({...r,config:parse(r.config),active:!!r.active});
const bad=message=>Object.assign(new Error(message),{status:400});
export function validate(kind,b){
 if(!own(spec,kind))throw bad('Unknown master type');
 const code=String(b.code??'').trim().toUpperCase(),name=String(b.name??'').trim();
 if(!/^[A-Z0-9_-]{1,40}$/.test(code)||!name||name.length>160)throw bad('Enter valid code and name (max 160 characters).');
 if(typeof b.active!=='boolean')throw bad('Active must be boolean');
 const config={};
 for(const [key,[type,label]] of Object.entries(spec[kind][1])){
  const v=b.config?.[key];
  if(type==='bool'){if(typeof v!=='boolean')throw bad(label+' must be boolean');config[key]=v;}
  else if(type==='int'||type==='money'){const n=Number(v);if(v===''||v==null||!Number.isFinite(n)||n<0||n>(type==='int'?3650:999999999)|| (type==='int'?!Number.isInteger(n):Math.abs(n*100-Math.round(n*100))>0.00001))throw bad('Invalid '+label);config[key]=n;}
  else {const t=String(v??'').trim();if((!t&&type!=='optional')||t.length>(type==='text'?3000:300))throw bad('Invalid '+label);if(own(choices,type)&&!choices[type].includes(t))throw bad('Invalid '+label);config[key]=t;}
 }
 return {code,name,active:b.active,config};
}
export function installMainMasters(app,pool,origin){
 const admin=(req,res,next)=>!req.wfUser?res.status(401).json({ok:false,message:'Sign in first'}):req.wfUser.role!=='ADMIN'?res.status(403).json({ok:false,message:'Admin only'}):next();
 const fail=(res,e)=>{if(!e.status)console.error('[Main masters]',e.code||e.message);res.status(e.status||(e.code==='ER_DUP_ENTRY'?409:500)).json({ok:false,message:e.status?e.message:e.code==='ER_DUP_ENTRY'?'Code already exists':e.code==='ER_NO_SUCH_TABLE'?'Apply Phase 2 SQL migration first.':'Master request failed. Check server logs.'});};
 app.post(base+'/seed-services',origin,admin,async(req,res)=>{let conn;try{if(req.body?.confirmed!==true)throw bad('Confirm catalogue loading');conn=await pool.getConnection();await conn.beginTransaction();const result=await seedCatalogue(conn,String(req.wfUser.username).slice(0,100),validate);await conn.commit();res.json({ok:true,...result});}catch(e){if(conn)await conn.rollback().catch(()=>{});fail(res,e);}finally{conn?.release();}});
 app.get(base+'/config',admin,(_req,res)=>res.json({ok:true,spec,choices}));
 app.get(base,admin,async(req,res)=>{try{const kind=String(req.query.kind||'');if(!own(spec,kind))throw bad('Unknown master type');const page=Number(req.query.page||1);if(!Number.isSafeInteger(page)||page<1||page>100000)throw bad('Invalid page');const q=String(req.query.q||'').slice(0,160);const params=[kind,'%'+q+'%','%'+q+'%'];const where='kind=? AND (name LIKE ? OR code LIKE ?)';const [[count]]=await pool.execute('SELECT COUNT(*) total FROM wf_main_masters WHERE '+where,params);const [rows]=await pool.execute('SELECT * FROM wf_main_masters WHERE '+where+' ORDER BY code LIMIT 100 OFFSET '+((page-1)*100),params);res.json({ok:true,total:Number(count.total),rows:rows.map(normalize)});}catch(e){fail(res,e);}});
 app.get(base+'/options',admin,async(req,res)=>{try{const kind=String(req.query.kind||'');if(!own(spec,kind))throw bad('Unknown master type');const [rows]=await pool.execute('SELECT code,name FROM wf_main_masters WHERE kind=? AND active=1 ORDER BY name LIMIT 5001',[kind]);if(rows.length>5000)throw Object.assign(new Error('Too many options; contact administrator'),{status:409});res.json({ok:true,rows});}catch(e){fail(res,e);}});
 app.post(base+'/save',origin,admin,async(req,res)=>{let conn;try{const b=req.body||{},kind=String(b.kind||''),v=validate(kind,b);conn=await pool.getConnection();await conn.beginTransaction();let old=null,id=null;
  if(b.id!=null){if(!/^\d{1,18}$/.test(String(b.id)))throw bad('Invalid ID');[[old]]=await conn.execute('SELECT * FROM wf_main_masters WHERE id=? AND kind=? FOR UPDATE',[b.id,kind]);if(!old)throw Object.assign(new Error('Record not found'),{status:404});if(Number(old.version)!==Number(b.version))throw Object.assign(new Error('Record changed; reload and retry'),{status:409});if(old.code!==v.code)throw bad('Existing codes cannot be renamed');id=old.id;}
  for(const [key,[type]] of Object.entries(spec[kind][1]))if(own(spec,type)){const [[ref]]=await conn.execute('SELECT id FROM wf_main_masters WHERE kind=? AND code=? AND active=1 FOR UPDATE',[type,v.config[key]]);if(!ref && !(old&&!v.active&&parse(old.config)[key]===v.config[key]))throw bad('Select active '+key);}
  if(old&&!v.active&&old.active){for(const [dependent,entry] of Object.entries(spec))for(const [key,[type]] of Object.entries(entry[1]))if(type===kind){const [[ref]]=await conn.execute('SELECT id FROM wf_main_masters WHERE kind=? AND active=1 AND JSON_UNQUOTE(JSON_EXTRACT(config,?))=? LIMIT 1 FOR UPDATE',[dependent,'$.'+key,v.code]);if(ref)throw Object.assign(new Error('Deactivate or reassign dependent '+dependent+' records first'),{status:409});}}
  const actor=String(req.wfUser.username).slice(0,100);if(old){await conn.execute('UPDATE wf_main_masters SET name=?,config=?,active=?,version=version+1,updated_by=? WHERE id=?',[v.name,JSON.stringify(v.config),v.active?1:0,actor,id]);}else{const [r]=await conn.execute('INSERT INTO wf_main_masters(kind,code,name,config,active,updated_by) VALUES(?,?,?,?,?,?)',[kind,v.code,v.name,JSON.stringify(v.config),v.active?1:0,actor]);id=r.insertId;}
  await conn.execute('INSERT INTO wf_main_master_audit(master_id,actor,action,before_data,after_data) VALUES(?,?,?,?,?)',[id,actor,old?'UPDATE':'CREATE',old?JSON.stringify(normalize(old)):null,JSON.stringify(v)]);await conn.commit();res.json({ok:true,id});
 }catch(e){if(conn)await conn.rollback().catch(()=>{});fail(res,e);}finally{conn?.release();}});
 app.get(base+'/audit',admin,async(req,res)=>{try{if(!/^\d{1,18}$/.test(String(req.query.id)))throw bad('Invalid ID');const [rows]=await pool.execute('SELECT actor,action,created_at,before_data,after_data FROM wf_main_master_audit WHERE master_id=? ORDER BY id DESC LIMIT 100',[req.query.id]);res.json({ok:true,rows});}catch(e){fail(res,e);}});
}
