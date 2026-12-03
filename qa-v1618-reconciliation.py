"""Exercise actual query predicates on portable SQLite fixtures; not live MySQL QA."""
import sqlite3, json, subprocess, re
from pathlib import Path
r=Path(__file__).resolve().parent
js="""import {unread,historyRead,readColumns} from './wayforward-read-reconciliation.js';process.env.WF_COEXISTENCE_CAPTURE='true';process.env.WF_COEXISTENCE_PHONE_ID='123';console.log(JSON.stringify({list:unread(),history:historyRead('x'),pending:unread('m','c'),columns:readColumns()}));"""
sql=json.loads(subprocess.check_output(['node','--input-type=module','-e',js],cwd=r))
c=sqlite3.connect(':memory:');c.row_factory=sqlite3.Row;c.create_function('JSON_UNQUOTE',1,lambda s:s);c.create_collation('utf8mb4_bin',lambda a,b:(a>b)-(a<b))
c.executescript('''CREATE TABLE whatsapp_messages(id INTEGER PRIMARY KEY,wa_message_id TEXT,mobile TEXT,direction TEXT,body_text TEXT,created_at TEXT,delivery_status TEXT,message_type TEXT);
CREATE TABLE wf_clients(mobile TEXT PRIMARY KEY,client_name TEXT,service TEXT,assigned_to TEXT,stage TEXT,conversation_state TEXT,next_followup TEXT,last_read_id INTEGER);
CREATE TABLE wf_message_read_audit(message_id INTEGER,mobile TEXT,staff_id INTEGER);
CREATE TABLE wf_response_state(mobile TEXT PRIMARY KEY,resolved_through_id INTEGER,snoozed_until TEXT);
CREATE TABLE wf_wa_sync_messages(phone_id TEXT,message_id TEXT,mobile TEXT,direction TEXT,source TEXT,payload TEXT);
CREATE TABLE wf_reply_audit(wa_message_id TEXT,mobile TEXT,source TEXT);''')
source=(r/'wayforward-crm.js').read_text(); q=re.search(r'const \[rows\]=await pool.query\(`(SELECT m.mobile,\n    \(SELECT x.id.*?LIMIT 200)`\);',source,re.S).group(1).replace("${unread('m','w')}",sql['list']).replace("${historyRead('x')}",sql['history'])
monitor=(r/'wayforward-response-monitor.js').read_text();p=re.search(r'const \[rows\]=await pool.query\(`(SELECT m.mobile, MIN\(m.id\).*?LIMIT 500)`\);',monitor,re.S).group(1).replace("${unread('m','c')}",sql['pending']).replace('TIMESTAMPDIFF(SECOND,MIN(m.created_at),NOW())','0').replace('NOW()',"datetime('now')")
def msg(i,peer='A',direction='inbound',time='10:00:00',status='received',typ='text'):
 c.execute('INSERT INTO whatsapp_messages VALUES(?,?,?,?,?,?,?,?)',(i,'wamid.'+str(i),peer,direction,'text','2026-12-03 '+time,status,typ))
def hist(i,peer='A',direction='inbound',phone='123',status='READ'):
 c.execute('INSERT INTO wf_wa_sync_messages VALUES(?,?,?,?,?,?)',(phone,'wamid.'+str(i),peer,direction,'history',json.dumps({'history_context':{'status':status}})))
def inbox():return {x['mobile']:dict(x) for x in c.execute(q)}
def pending():return {x['mobile']:dict(x) for x in c.execute(p)}
def row(i):return dict(c.execute('SELECT '+sql['columns']+' FROM whatsapp_messages m LEFT JOIN wf_clients w ON w.mobile=m.mobile WHERE m.id=?',(i,)).fetchone())
msg(1);msg(2,time='10:01:00');assert inbox()['A']['unread']==2 and pending()['A']['pending_unread']==2
assert inbox()['A']['last_wa_message_id']=='wamid.2' and row(2)['meta_history_read_status']=='UNKNOWN'
print('PASS unknown state and WAMID retained')
hist(1,phone='999');hist(1,peer='B');hist(1,direction='outbound');hist(1,status='DELIVERED');assert inbox()['A']['unread']==2
print('PASS mismatched account/peer/direction and delivered are not read')
hist(1);assert inbox()['A']['unread']==1 and row(1)['meta_history_read_status']=='READ' and pending()['A']['pending_unread']==1
print('PASS history snapshot read clears exactly one badge, not reminder')
c.execute("INSERT INTO wf_message_read_audit VALUES(2,'A',5)");assert inbox()['A']['unread']==0 and pending()['A']['pending_unread']==0 and row(2)['meta_history_read_status']=='UNKNOWN'
print('PASS local audit independently clears badge without mobile attribution')
msg(3,time='10:02:00');msg(4,direction='outbound',time='10:03:00',status='sent');c.execute("INSERT INTO wf_reply_audit VALUES('wamid.4','A','MOBILE_APP')")
assert inbox()['A']['unread']==0 and 'A' not in pending() and row(3)['mobile_answered']==1 and row(3)['meta_history_read_status']=='UNKNOWN'
print('PASS mobile reply handles earlier messages without claiming read')
msg(5,time='10:04:00');assert inbox()['A']['unread']==1 and pending()['A']['pending_unread']==1
print('PASS newer incoming stays unread')
msg(6,direction='outbound',time='09:00:00',status='sent');c.execute("INSERT INTO wf_reply_audit VALUES('wamid.6','A','MOBILE_APP')");assert inbox()['A']['unread']==1 and inbox()['A']['latest_id']==5
print('PASS delayed older echo neither clears new badge nor changes chronological preview')
msg(7,'B',time='10:10:00');msg(8,'B','outbound','10:11:00','read');assert inbox()['B']['unread']==1 and row(7)['meta_history_read_status']=='UNKNOWN'
print('PASS outgoing customer read receipt not inbound mobile read')
assert list(inbox())[0]=='B';assert row(8)['wa_message_id']=='wamid.8'
print('PASS chronological order and outbound WAMID')
