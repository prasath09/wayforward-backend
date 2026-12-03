// Temporary opt-in Meta payload trace. No headers, tokens, or attachment downloads.
import {randomUUID} from 'node:crypto';
const env=k=>String(process.env[k]||'').trim();
const enabled=()=>env('WF_META_FULL_TRACE')==='true';
const secret=/token|authorization|password|secret|signature|credential|api[_-]?key|pin_code|otp|access_key/i;
const personal=/^(body|text|caption|name|formatted_name|first_name|last_name|filename|title|description|address|email|emails|phones|latitude|longitude|url|link|data|payload|display_phone_number|from|to|recipient_id|wa_id|phone|phone_number|vcard|details)$/i;
const structural=new Set(['type','status','code','id','timestamp','field','messaging_product','phone_number_id','message_status','read_status','is_read','read_at','action','language','category','billable','pricing_model','recipient_type','origin','object','conversation','errors']);
function clean(v,content,key='',depth=0){
 if(secret.test(key))return '[REDACTED]';
 if(depth>40)return '[DEPTH LIMIT]';
 if(v===null||typeof v==='boolean'||typeof v==='number')return (!content&&personal.test(key)&&typeof v==='number')?'[REDACTED]':v;
 if(typeof v==='string'){
  if(!content&&!structural.has(key)&&!(key==='id'))return '[REDACTED]';
  if(/^(url|link|data)$/i.test(key))return '[REDACTED]';
  // Avoid exposing common OTP/PIN strings even when content logging is enabled.
  return v.replace(/\b\d{4,8}\b/g,m=>/^(id|timestamp|phone_number_id|wa_id|from|to|recipient_id|code)$/i.test(key)?m:'[NUMBER REDACTED]');
 }
 if(Array.isArray(v))return v.map(x=>clean(x,content,key,depth+1));
 if(typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,clean(x,content,k,depth+1)]));
 return null;
}
function emit(stage,data,content,logger=console.info){try{logger('[WF META FULL]',JSON.stringify({stage,at:new Date().toISOString(),...clean(data,content)}));}catch{ /* diagnostics must not affect messaging */ }}
const contentEnabled=()=>env('WF_META_TRACE_CONTENT')==='true';
export function traceFullWebhook(payload,logger=console.info){if(!enabled())return;emit('SIGNED_WEBHOOK',{payload},contentEnabled(),logger);}
export function traceFullScreen(stage,rows,logger=console.info){if(!enabled()||env('WF_META_TRACE_REFRESH')!=='true')return;emit(stage,{rows},contentEnabled(),logger);}
export async function metaMessageFetch(url,options,fetcher=globalThis.fetch,logger=console.info){
 if(!enabled())return fetcher(url,options);
 const traceId=randomUUID();let request;
 try{request=JSON.parse(options.body);}catch{request=null;}
 emit('META_SEND_REQUEST',{id:traceId,request},contentEnabled(),logger);
 let response;
 try{response=await fetcher(url,options);}catch(err){emit('META_SEND_ERROR',{id:traceId,error:{type:err?.name||'Error'}},false,logger);throw err;}
 try{const result=await response.clone().json();emit('META_SEND_RESPONSE',{id:traceId,httpStatus:response.status,response:result},contentEnabled(),logger);}catch{emit('META_SEND_RESPONSE_NON_JSON',{id:traceId,httpStatus:response.status},false,logger);}
 return response;
}
