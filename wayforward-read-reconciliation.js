import {ensureCoexistence} from './wayforward-coexistence.js';
import {ensure4C} from './wayforward-phase4c.js';
export async function ensureReadReconciliation(pool){await ensureCoexistence(pool);await ensure4C(pool);}
// Aliases are fixed by callers, never request inputs. Only exact WAMID + peer + account history can establish snapshot read.
export function historyRead(m='m'){
 const phone=String(process.env.WF_COEXISTENCE_PHONE_ID||'').trim();
 if(process.env.WF_COEXISTENCE_CAPTURE!=='true'||!/^\d{1,32}$/.test(phone))return '0';
 return `EXISTS (SELECT 1 FROM wf_wa_sync_messages h WHERE h.phone_id='${phone}' AND h.message_id=${m}.wa_message_id COLLATE utf8mb4_bin AND h.mobile=${m}.mobile AND h.direction='inbound' AND h.source='history' AND UPPER(JSON_UNQUOTE(JSON_EXTRACT(h.payload,'$.history_context.status')))='READ')`;
}
export function employeeRead(m='m'){return `EXISTS (SELECT 1 FROM wf_message_read_audit a WHERE a.message_id=${m}.id AND a.mobile=${m}.mobile)`;}
// A genuine mobile reply handles prior messages, but is NOT proof of a mobile read receipt.
export function mobileAnswered(m='m'){return `EXISTS (SELECT 1 FROM whatsapp_messages o JOIN wf_reply_audit r ON r.wa_message_id=o.wa_message_id COLLATE utf8mb4_bin AND r.mobile=o.mobile AND r.source='MOBILE_APP' WHERE o.mobile=${m}.mobile AND o.direction='outbound' AND o.delivery_status IN ('sent','delivered','read','accepted') AND o.message_type NOT IN ('reaction','edit','revoke','unknown') AND o.created_at>${m}.created_at)`;}
export function unread(m='m',c='w'){return `${m}.direction='inbound' AND ${m}.id>COALESCE(${c}.last_read_id,0) AND NOT ${employeeRead(m)} AND NOT ${historyRead(m)} AND NOT ${mobileAnswered(m)}`;}
export function readColumns(m='m',c='w'){return `${m}.wa_message_id, 'UNKNOWN' mobile_read_status, NULL mobile_read_at, CASE WHEN ${m}.direction='inbound' AND ${historyRead(m)} THEN 'READ' ELSE 'UNKNOWN' END meta_history_read_status, CASE WHEN ${m}.direction='inbound' AND ${mobileAnswered(m)} THEN 1 ELSE 0 END mobile_answered, CASE WHEN ${unread(m,c)} THEN 1 ELSE 0 END crm_unread`;}
