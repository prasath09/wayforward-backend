import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {fetchMedia} from './wayforward-phase4d.js';
Object.assign(process.env,{WHATSAPP_PHONE_NUMBER_ID:'123',WHATSAPP_ACCESS_TOKEN:' mock-token ',WHATSAPP_GRAPH_VERSION:'v25.0',WF_MEDIA_DOWNLOAD_MB:'5'});
const bytes=Buffer.from('test image bytes'),hash=crypto.createHash('sha256').update(bytes).digest('hex');
let scenario='ok',calls=[];
globalThis.fetch=async(url,options)=>{url=String(url);calls.push(url);assert.equal(options.headers.Authorization,'Bearer mock-token');if(url.startsWith('https://graph.facebook.com/')){assert.match(url,/phone_number_id=123/);if(scenario==='error')return Response.json({error:{code:100,error_subcode:33}},{status:400});return Response.json({url:scenario==='unsafe'?'https://example.org/media':'https://lookaside.fbsbx.com/media',file_size:scenario==='large'?6*1024*1024:bytes.length,sha256:scenario==='checksum'?'bad':hash,mime_type:'image/png'});}return new Response(bytes);};
const row={meta_id:'456',mime:'image/png'};assert.deepEqual((await fetchMedia(row)).data,bytes);assert.equal(calls.length,2);
for(const [s,expected] of [['error',/code 100, subcode 33/],['unsafe',/Untrusted/],['large',/size limit/],['checksum',/checksum/]]){scenario=s;await assert.rejects(fetchMedia(row),expected);}
console.log('PASS metadata phone ID, trimmed credentials, successful media download, Meta error codes, URL allowlist, size and checksum');
