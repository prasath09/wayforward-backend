import {metaMessageFetch,traceFullWebhook,traceFullScreen} from './wayforward-meta-full-trace.js';
import {traceIngress,traceWebhookRows} from './wayforward-message-trace.js';
import {observeReadDiagnostics} from './wayforward-read-diagnostics.js';
import {captureCoexistence} from './wayforward-coexistence.js';
import {captureMedia} from './wayforward-phase4d.js';
import crypto from 'node:crypto';
import express from 'express';

const env = name => String(process.env[name] || '').trim();
const digits = v => String(v ?? '').replace(/\D/g, '');
const testMode = () => env('WHATSAPP_MODE').toLowerCase() === 'test';
const maskMobile = v => { const x=digits(v); return x ? ('***' + x.slice(-4)) : '(unknown)'; };
const logMessageBody = () => testMode() && env('WHATSAPP_LOG_MESSAGE_BODY').toLowerCase() === 'true';

function equalsConstantTime(a,b) {
  const x=Buffer.from(String(a)), y=Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x,y);
}
function adminOnly(req,res,next) {
  const secret=env('WHATSAPP_ADMIN_KEY');
  if (!secret) return res.status(503).json({ok:false,message:'WHATSAPP_ADMIN_KEY is not configured.'});
  if (!equalsConstantTime(req.get('x-whatsapp-admin-key')||'',secret)) return res.status(401).json({ok:false,message:'Unauthorized.'});
  next();
}

let schemaPromise;
async function ensureSchema(pool) {
  if (!schemaPromise) schemaPromise=(async()=>{
    await pool.query(`CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      wa_message_id VARCHAR(200) NOT NULL,
      direction VARCHAR(12) NOT NULL,
      mobile VARCHAR(24) NOT NULL,
      message_type VARCHAR(30) NOT NULL,
      body_text TEXT NULL,
      delivery_status VARCHAR(32) NOT NULL DEFAULT 'pending',
      error_detail TEXT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_wa_msg_id (wa_message_id),
      KEY idx_wa_mobile_created (mobile,created_at),
      KEY idx_wa_status (delivery_status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await pool.query(`CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      event_hash CHAR(64) NOT NULL UNIQUE,
      event_type VARCHAR(40) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  })().catch(e=>{schemaPromise=null;throw e;});
  return schemaPromise;
}

async function saveMessage(pool, {id,direction,mobile,type,body,status,error,epoch}) {
  if (!id) return;
  await pool.execute(`INSERT INTO whatsapp_messages
   (wa_message_id,direction,mobile,message_type,body_text,delivery_status,error_detail,created_at)
   VALUES (?,?,?,?,?,?,?,COALESCE(FROM_UNIXTIME(?),CURRENT_TIMESTAMP))
   ON DUPLICATE KEY UPDATE
    delivery_status=IF(VALUES(delivery_status)='received',delivery_status,VALUES(delivery_status)),
    error_detail=COALESCE(VALUES(error_detail),error_detail)`,
    [id,direction,mobile,type,body||null,status||'pending',error||null,epoch??null]);
}

async function handleWebhook(pool, payload) {
  await ensureSchema(pool);
  for (const entry of payload?.entry||[]) for (const change of entry?.changes||[]) {
    if (change?.field !== 'messages') { await captureCoexistence(pool,entry,change); continue; }
    const value=change.value||{};
    if(env('WHATSAPP_MODE').toLowerCase()==='production'){
      const waba=env('WHATSAPP_WABA_ID')||env('WAYFORWARD_WABA_ID'), phone=env('WHATSAPP_PHONE_NUMBER_ID');
      if(!waba||!phone||String(entry.id)!==waba||String(value.metadata?.phone_number_id)!==phone){console.warn('[WhatsApp WEBHOOK] rejected: account metadata mismatch');continue;}
    }
    for (const msg of value.messages||[]) {
      const mobile=digits(msg.from);
      const epoch=Number(msg.timestamp);
      if(!/^\d{8,15}$/.test(mobile)||!msg.id||!Number.isSafeInteger(epoch)||epoch<=0||epoch>Math.floor(Date.now()/1000)+60){console.warn('[WhatsApp INCOMING] skipped invalid metadata');continue;}
      const body=msg.text?.body||msg.button?.text||msg.interactive?.button_reply?.title||msg[msg.type]?.caption||'';
      // Log receipt immediately, then persist. Message bodies are printed only with an explicit test-mode opt-in.
      console.info('[WhatsApp INCOMING]', {from:maskMobile(mobile),type:msg.type||'unknown',messageId:msg.id||'(missing)',...(logMessageBody()?{text:body}: {})});
      await saveMessage(pool,{id:msg.id,direction:'inbound',mobile,type:msg.type||'unknown',body,status:'received',epoch});
      await captureMedia(pool,msg,mobile);
      console.info('[WhatsApp SAVED]', {direction:'inbound',from:maskMobile(mobile),messageId:msg.id||'(missing)'});
    }
    for (const status of value.statuses||[]) {
      // A status may arrive before the outgoing message is inserted: only update an existing row.
      if(!status.id) continue;
      const deliveryStatus=String(status.status||'unknown').slice(0,32);
      const errorText=status.errors?.map(e=>e.message||e.title||'').join('; ').slice(0,2000)||null;
      const [result]=await pool.execute(`UPDATE whatsapp_messages SET delivery_status=?,error_detail=? WHERE wa_message_id=? AND direction='outbound'`,
        [deliveryStatus,errorText,status.id]);
      console.info('[WhatsApp STATUS]', {to:maskMobile(status.recipient_id),status:deliveryStatus,messageId:status.id,matchedRows:result.affectedRows});
    }
  }
}

export function installWhatsApp(app,pool) {
  app.get('/api/whatsapp/webhook',(req,res)=>{
    const mode=String(req.query['hub.mode']||'');
    const verify=env('WHATSAPP_VERIFY_TOKEN');
    if (mode==='subscribe' && verify && equalsConstantTime(req.query['hub.verify_token']||'',verify))
      return res.status(200).type('text/plain').send(String(req.query['hub.challenge']||''));
    return res.sendStatus(403);
  });

  app.post('/api/whatsapp/webhook',express.raw({type:'application/json',limit:'1mb'}),async(req,res)=>{
    const secret=env('WHATSAPP_APP_SECRET');
    const body=Buffer.isBuffer(req.body)?req.body:Buffer.alloc(0);
    const sig=String(req.get('x-hub-signature-256')||'');
    const expected='sha256='+crypto.createHmac('sha256',secret||'').update(body).digest('hex');
    if (!secret || !equalsConstantTime(sig,expected)) { console.warn('[WhatsApp WEBHOOK] rejected: invalid signature or missing app secret'); return res.sendStatus(403); }
    let payload;
    try { payload=JSON.parse(body.toString('utf8')); } catch { console.warn('[WhatsApp WEBHOOK] rejected: invalid JSON'); return res.sendStatus(400); }
    try {
      if(payload?.sample?.field==='smb_message_echoes')console.info('[WF COEXISTENCE]',{field:'smb_message_echoes',outcome:'dashboard_sample_not_projected'});
      // Message IDs are unique, so duplicate webhook retries are safe.
      // Do not mark a webhook processed before its messages are persisted.
      try { observeReadDiagnostics(payload); } catch { console.warn('[WF READ DIAG] observer_failed'); }
      try { traceFullWebhook(payload); traceIngress(payload); } catch { console.warn('[WF MSG TRACE] ingress_trace_failed'); }
      await handleWebhook(pool,payload);
      try { await traceWebhookRows(pool,payload,'WEBHOOK_PERSISTED'); } catch { console.warn('[WF MSG TRACE] database_trace_failed'); }
      res.sendStatus(200);
    } catch(e) { console.error('WhatsApp webhook failed:',e.code||'UNKNOWN'); res.sendStatus(500); }
  });

  app.get('/api/whatsapp/status',adminOnly,(_req,res)=>res.json({
    ok:true,mode:env('WHATSAPP_MODE')||'disabled',
    configured:!!(env('WHATSAPP_ACCESS_TOKEN')&&env('WHATSAPP_PHONE_NUMBER_ID')),
    webhookConfigured:!!(env('WHATSAPP_VERIFY_TOKEN')&&env('WHATSAPP_APP_SECRET'))
  }));

  app.post('/api/whatsapp/test-send',express.json({limit:'20kb'}),adminOnly,async(req,res)=>{
    if(!testMode()) return res.status(403).json({ok:false,message:'Only WHATSAPP_MODE=test is supported in Phase 1.'});
    const phone=digits(req.body?.to);
    const allowlist=env('WHATSAPP_TEST_RECIPIENTS').split(',').map(digits).filter(Boolean);
    if(!/^\d{8,15}$/.test(phone)||!allowlist.includes(phone))
      return res.status(400).json({ok:false,message:'Recipient must be a verified number in WHATSAPP_TEST_RECIPIENTS, with country code.'});
    const token=env('WHATSAPP_ACCESS_TOKEN'),phoneId=env('WHATSAPP_PHONE_NUMBER_ID');
    if(!token||!/^\d+$/.test(phoneId))return res.status(503).json({ok:false,message:'WhatsApp API credentials are missing.'});
    const version=env('WHATSAPP_GRAPH_VERSION')||'v25.0';
    if(!/^v\d+\.\d+$/.test(version))return res.status(400).json({ok:false,message:'Invalid WHATSAPP_GRAPH_VERSION.'});
    try {
      const response=await metaMessageFetch(`https://graph.facebook.com/${version}/${phoneId}/messages`,{
        method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
        body:JSON.stringify({messaging_product:'whatsapp',to:phone,type:'template',template:{name:'hello_world',language:{code:'en_US'}}}),
        signal:AbortSignal.timeout(15000)
      });
      const data=await response.json();
      if(!response.ok) return res.status(502).json({ok:false,message:'Meta rejected the message.',metaError:data?.error?.message||'Unknown API error',code:data?.error?.code||null});
      const messageId=data?.messages?.[0]?.id;
      if(messageId){await ensureSchema(pool);await saveMessage(pool,{id:messageId,direction:'outbound',mobile:phone,type:'template',body:'hello_world',status:'accepted'});}
      return res.json({ok:true,message:'Meta accepted the test message. Delivery must be confirmed on WhatsApp or through statuses.',messageId:messageId||null});
    } catch(e) {console.error('WhatsApp test send failed:',e?.message);return res.status(502).json({ok:false,message:'Could not send WhatsApp test message.'});}
  });

  app.get('/api/whatsapp/messages',adminOnly,async(req,res)=>{
    try{
      await ensureSchema(pool);
      const mobile=digits(req.query.mobile||'');
      if(!/^\d{8,15}$/.test(mobile))return res.status(400).json({ok:false,message:'Enter mobile with country code.'});
      const [rows]=await pool.execute(`SELECT id,wa_message_id,direction,mobile,message_type,body_text,delivery_status,created_at,updated_at FROM whatsapp_messages WHERE mobile=? ORDER BY id DESC LIMIT 100`,[mobile]);
      res.json({ok:true,rows:rows.reverse()});
    }catch(e){console.error('WhatsApp messages:',e);res.status(500).json({ok:false,message:'Could not retrieve messages.'});}
  });
}

// Safe to call repeatedly: CREATE TABLE IF NOT EXISTS, no existing records removed.
export async function initializeWhatsAppSchema(pool) {
  return ensureSchema(pool);
}
