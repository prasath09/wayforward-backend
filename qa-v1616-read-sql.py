"""Portable SQL semantics fixture (SQLite, not MySQL integration)."""
import re, sqlite3
from pathlib import Path
r=Path(__file__).resolve().parent
source=(r/'wayforward-crm.js').read_text()
q=re.search(r'const \[rows\]=await pool.query\(`(SELECT m.mobile,\n    \(SELECT x.id.*?LIMIT 200)`\);',source,re.S).group(1)
monitor=(r/'wayforward-response-monitor.js').read_text()
p=re.search(r'const \[rows\]=await pool.query\(`(SELECT m.mobile, MIN\(m.id\).*?LIMIT 500)`\);',monitor,re.S).group(1)
p=p.replace('TIMESTAMPDIFF(SECOND,MIN(m.created_at),NOW())','0').replace('NOW()',"datetime('now')")
c=sqlite3.connect(':memory:');c.row_factory=sqlite3.Row
c.executescript('''CREATE TABLE whatsapp_messages(id INTEGER PRIMARY KEY,mobile TEXT,direction TEXT,body_text TEXT,created_at TEXT,delivery_status TEXT);
CREATE TABLE wf_clients(mobile TEXT PRIMARY KEY,client_name TEXT,service TEXT,assigned_to TEXT,stage TEXT,conversation_state TEXT,next_followup TEXT,last_read_id INTEGER);
CREATE TABLE wf_message_read_audit(message_id INTEGER,mobile TEXT,staff_id INTEGER);
CREATE TABLE wf_response_state(mobile TEXT PRIMARY KEY,resolved_through_id INTEGER,snoozed_until TEXT);''')
def insert(*row):c.execute('INSERT INTO whatsapp_messages VALUES(?,?,?,?,?,?)',row)
insert(1,'A','inbound','newest','2026-12-02 20:01:00','received')
insert(2,'B','inbound','latest B','2026-12-02 19:52:00','received')
insert(3,'C','inbound','5 pm','2026-12-02 17:31:00','received')
insert(4,'D','inbound','yesterday','2026-12-01 14:00:00','received')
insert(100,'B','outbound','late old echo','2026-12-01 12:00:00','sent')
def inbox():return {r['mobile']:dict(r) for r in c.execute(q)}
def pending():return {r['mobile']:dict(r) for r in c.execute(p)}
assert list(inbox())==['A','B','C','D'];assert inbox()['B']['latest_id']==2 and inbox()['B']['last_text']=='latest B' and inbox()['B']['last_direction']=='inbound'
print('PASS chronology and preview use latest timestamp, not late insertion ID')
assert inbox()['A']['unread']==1 and pending()['A']['pending_unread']==1
c.executemany('INSERT INTO wf_message_read_audit VALUES(?,?,?)',[(1,'A',5),(1,'A',6)])
assert inbox()['A']['unread']==0 and pending()['A']['pending_unread']==0
print('PASS multiple readers clear one badge without clearing unanswered conversation')
insert(101,'A','inbound','fresh','2026-12-02 20:02:00','received')
assert inbox()['A']['unread']==1 and pending()['A']['pending_unread']==1
c.execute('INSERT INTO wf_message_read_audit VALUES(101,\'wrong-mobile\',5)')
assert inbox()['A']['unread']==1
print('PASS new incoming stays unread; another conversation audit cannot clear it')
c.execute('INSERT INTO wf_message_read_audit VALUES(101,\'A\',5)')
assert inbox()['A']['unread']==0 and pending()['A']['pending_unread']==0
insert(102,'A','outbound','reply','2026-12-02 20:03:00','sent')
assert 'A' not in pending() and inbox()['A']['last_direction']=='outbound'
print('PASS successful reply clears response pending separately')
c.execute("INSERT INTO wf_clients(mobile,last_read_id) VALUES('C',3)")
assert inbox()['C']['unread']==0 and pending()['C']['pending_unread']==0
print('PASS existing read watermark remains compatible')
insert(103,'C','inbound','after old mark','2026-12-02 20:04:00','received')
assert list(inbox())[0]=='C' and inbox()['C']['unread']==1
print('PASS newer message promotes conversation and remains unread')
print('6 SQL semantics fixture checks passed; live MySQL compatibility not tested.')
