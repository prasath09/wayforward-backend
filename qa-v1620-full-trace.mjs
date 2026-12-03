import assert from 'node:assert/strict';
import {traceFullWebhook,traceFullScreen,metaMessageFetch} from './wayforward-meta-full-trace.js';
const logs=[];const logger=(tag,s)=>logs.push(JSON.parse(s));
const payload={entry:[{changes:[{field:'messages',value:{messages:[{id:'wamid.TEST',from:'919000000001',text:{body:'test 123456'},new_parameter:{status:'read',access_token:'SECRET'}}],statuses:[{id:'wamid.TEST',status:'read'}]}}]}]};
process.env.WF_META_FULL_TRACE='false';traceFullWebhook(payload,logger);assert.equal(logs.length,0);
process.env.WF_META_FULL_TRACE='true';traceFullWebhook(payload,logger);assert.equal(logs[0].payload.entry[0].changes[0].value.messages[0].new_parameter.status,'read');assert(!JSON.stringify(logs).includes('SECRET'));assert(!JSON.stringify(logs).includes('919000000001'));assert(!JSON.stringify(logs).includes('test 123456'));
process.env.WF_META_TRACE_CONTENT='true';traceFullWebhook(payload,logger);assert(JSON.stringify(logs[1]).includes('test [NUMBER REDACTED]'));assert(!JSON.stringify(logs[1]).includes('SECRET'));
const response=await metaMessageFetch('https://graph.facebook.com/test/messages',{body:JSON.stringify({type:'text',text:{body:'hello'}})},async()=>new Response(JSON.stringify({messages:[{id:'wamid.TEST',message_status:'accepted'}]}),{status:200}),logger);assert.equal((await response.json()).messages[0].id,'wamid.TEST');assert.equal(logs[2].id,logs[3].id);assert.equal(logs[3].response.messages[0].message_status,'accepted');
process.env.WF_META_TRACE_REFRESH='true';traceFullScreen('INBOX_REFRESH',[{mobile_read_status:'UNKNOWN'}],logger);assert.equal(logs[4].stage,'INBOX_REFRESH');console.log('PASS full trace enablement, nested fields, content protection, request correlation, response readability and refresh');
