import {metaMessageFetch,traceFullWebhook,traceFullScreen} from './wayforward-meta-full-trace.js';
import {recipientAllowed,recipientError,windowOpen,serviceReplyAllowed} from './wayforward-messaging-mode.js';
import crypto from 'node:crypto';
import {communicationScope} from './wayforward-communication-policy.js';
import {ensure4D} from './wayforward-phase4d.js';
import {ensure4C,recordReply} from './wayforward-phase4c.js';
const env=k=>String(process.env[k]||'').trim();
const types={pdf:['application/pdf','document'],doc:['application/msword','document'],docx:['application/vnd.openxmlformats-officedocument.wordprocessingml.document','document'],xls:['application/vnd.ms-excel','document'],xlsx:['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','document'],ppt:['application/vnd.ms-powerpoint','document'],pptx:['application/vnd.openxmlformats-officedocument.presentationml.presentation','document'],txt:['text/plain','document'],jpg:['image/jpeg','image'],jpeg:['image/jpeg','image'],png:['image/png','image'],mp4:['video/mp4','video'],mp3:['audio/mpeg','audio'],ogg:['audio/ogg','audio'],aac:['audio/aac','audio'],m4a:['audio/mp4','audio'],amr:['audio/amr','audio']};
export function validateUpload(x){const filename=String(x.filename||'').replace(/[\\/\x00-\x1f\x7f]/g,'_').trim().slice(0,255);const ext=filename.split('.').pop().toLowerCase(),spec=types[ext];if(!spec||!filename.includes('.'))throw Error('Unsupported file format. Select PDF, Office, TXT, JPG, PNG, MP4 or supported audio.');const raw=x.data;if(typeof raw!=='string'||raw.length>Math.ceil(5*1024*1024/3)*4||!raw.length||raw.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw))throw Error('Invalid file or file exceeds 5 MB.');const data=Buffer.from(raw,'base64');const limit=Math.min(5,Math.max(1,Number(env('WF_MEDIA_MAX_MB'))||5))*1024*1024;if(!data.length||data.length>limit)throw Error('File exceeds configured upload limit.');const ascii=(a,b)=>data.subarray(a,b).toString('ascii');if(ext==='pdf'&&ascii(0,5)!=='%PDF-'||['jpg','jpeg'].includes(ext)&&!(data[0]===255&&data[1]===216)||ext==='png'&&!data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||['docx','xlsx','pptx'].includes(ext)&&ascii(0,2)!=='PK'||['doc','xls','ppt'].includes(ext)&&!data.subarray(0,8).equals(Buffer.from('d0cf11e0a1b11ae1','hex')))throw Error('File contents do not match the selected format.');const caption=String(x.caption||'').trim();if(caption.length>1024)throw Error('Attachment caption must be at most 1024 characters.');if(spec[1]==='audio'&&caption)throw Error('Audio attachments cannot have a caption. Send text separately.');return {filename,data,mime:spec[0],type:spec[1],caption};}
export function installMediaSend(app,pool,auth,origin,testOnly){
 const fail=(res,code,message)=>res.status(code).json({ok:false,message});
 app.post('/api/wayforward/phase3/4d/send',origin,auth,testOnly,async(req,res)=>{
  const x=req.body||{},mobile=String(x.mobile||'').replace(/\D/g,'');let f;
  try{f=validateUpload(x);}catch(e){return fail(res,400,e.message);}
  if(!/^\d{8,15}$/.test(mobile))return fail(res,400,'Invalid recipient.');
  let sentId=null,metaId=null;
  try{
   if(!await communicationScope(pool,req.wfUser,mobile,null,{legacy:true}))return fail(res,403,'Recipient is outside authorized direct-client scope.');
   if(!recipientAllowed(mobile))return fail(res,403,recipientError());
   const phone=env('WHATSAPP_PHONE_NUMBER_ID'),token=env('WHATSAPP_ACCESS_TOKEN'),version=env('WHATSAPP_GRAPH_VERSION')||'v25.0';
   if(!/^\d+$/.test(phone)||!token||!/^v\d+\.\d+$/.test(version))return fail(res,503,'Meta WhatsApp configuration is incomplete.');
   await ensure4D(pool);await ensure4C(pool);
   const [[last]]=await pool.execute("SELECT MAX(created_at) last_at FROM whatsapp_messages WHERE mobile=? AND direction='inbound'",[mobile]);
   if(!windowOpen(last?.last_at))return fail(res,409,'Customer-service window expired. Ask the recipient to message first.');
   if(!await serviceReplyAllowed(pool,mobile,last?.last_at))return fail(res,403,'Customer has declined or withdrawn communication consent, or the reply is no longer eligible.');
   const [[usage]]=await pool.query("SELECT COALESCE(SUM(byte_size),0) used FROM wf_media4d WHERE status='READY'");
   const quota=Math.min(1024,Math.max(10,Number(env('WF_MEDIA_TOTAL_MB'))||100))*1024*1024;
   if(Number(usage.used)+f.data.length>quota)return fail(res,409,'Private attachment storage limit reached. Contact Admin.');
   const root=`https://graph.facebook.com/${version}/${phone}`,headers={Authorization:`Bearer ${token}`};
   const form=new FormData();form.append('messaging_product','whatsapp');form.append('type',f.mime);form.append('file',new Blob([f.data],{type:f.mime}),f.filename);
   const upload=await fetch(root+'/media',{method:'POST',headers,body:form,redirect:'error',signal:AbortSignal.timeout(30000)});const u=await upload.json().catch(()=>({}));
   if(!upload.ok||!/^\d+$/.test(String(u.id||'')))return fail(res,502,'Meta upload rejected: '+String(u.error?.message||'No media ID returned').slice(0,300));metaId=String(u.id);
   const [[latest]]=await pool.execute("SELECT MAX(created_at) last_at FROM whatsapp_messages WHERE mobile=? AND direction='inbound'",[mobile]);
   if(!windowOpen(latest?.last_at))return fail(res,409,'Customer-service window expired before attachment send.');
   if(!await serviceReplyAllowed(pool,mobile,latest?.last_at))return fail(res,403,'Customer consent or reply eligibility changed before attachment send.');
   const media={id:metaId,...(f.type==='document'?{filename:f.filename}:{}),...(f.caption?{caption:f.caption}:{})};
   const r=await metaMessageFetch(root+'/messages',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',to:mobile,type:f.type,[f.type]:media}),redirect:'error',signal:AbortSignal.timeout(30000)});const j=await r.json().catch(()=>({}));
   if(!r.ok)return fail(res,502,'Meta rejected attachment: '+String(j.error?.message||'Unknown API error').slice(0,300));sentId=j.messages?.[0]?.id;
   if(!sentId)return fail(res,502,'Meta returned no message ID. Check WhatsApp before retrying.');
   const conn=await pool.getConnection();try{await conn.beginTransaction();await conn.execute("INSERT INTO whatsapp_messages(wa_message_id,direction,mobile,message_type,body_text,delivery_status) VALUES (?,'outbound',?,?,?,'accepted') ON DUPLICATE KEY UPDATE wa_message_id=wa_message_id",[sentId,mobile,f.type,f.caption||null]);
   // Queue recovery uses Meta ID if private storage fails; do not resend an accepted message.
   const [row]=await conn.execute("INSERT INTO wf_media4d(wa_message_id,mobile,meta_id,filename,mime,status,byte_size,content,sha256) VALUES (?,?,?,?,?,'READY',?,?,?)",[sentId,mobile,metaId,f.filename,f.mime,f.data.length,f.data,crypto.createHash('sha256').update(f.data).digest('hex')]);
   await conn.execute("INSERT INTO wf_media_audit4d(media_id,staff_id,actor,action,detail) VALUES (?,?,?,'SENT',?)",[row.insertId,Number(req.wfUser.id)||0,String(req.wfUser.displayName||req.wfUser.username||'Admin').slice(0,100),'Meta accepted attachment']);await recordReply(conn,req.wfUser,mobile,sentId,'CHAT');await conn.commit();}catch(e){await conn.rollback();throw e;}finally{conn.release();}
   return res.json({ok:true,messageId:sentId,notice:'Meta accepted attachment; delivery is tracked separately.'});
  }catch(e){console.error('[WF media send]',e.message);if(sentId){try{await pool.execute("INSERT IGNORE INTO whatsapp_messages(wa_message_id,direction,mobile,message_type,body_text,delivery_status) VALUES (?,'outbound',?,?,?,'accepted')",[sentId,mobile,f.type,f.caption||null]);await pool.execute('INSERT IGNORE INTO wf_media4d(wa_message_id,mobile,meta_id,filename,mime) VALUES (?,?,?,?,?)',[sentId,mobile,metaId,f.filename,f.mime]);}catch{}return res.json({ok:true,messageId:sentId,notice:'Meta accepted attachment but local storage/audit failed. Check chat and Documents; do not resend.'});}return fail(res,502,metaId?'Attachment send outcome uncertain. Check recipient before retrying.':'Attachment upload failed. Check server logs and file limits.');}
 });
}
