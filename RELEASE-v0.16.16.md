# v0.16.16 STAGING — Chat list chronology and read-state consistency

Baseline: Hostinger v0.16.15 backend and WhatsApp Coolify frontend. No Main CRM frontend update is necessary. Keep production/test policy, settings and coexistence configuration unchanged.

## Changes
- Conversation API selects latest message ID, text and direction using created_at DESC, id DESC; frontend also sorts by last_at and uses ID only for ties. Contacts without messages follow conversations. Display uses Asia/Kolkata. No global database timezone changes.
- Inbox unread count excludes inbound messages already recorded in wf_message_read_audit by any authenticated staff member, in addition to respecting existing last_read_id watermark. No historical records are reset.
- WhatsApp frontend records actually viewed messages using existing visibility audit, not blanket MAX(id) on selection. Unseen messages may remain unread until viewed. The old /read endpoint remains for compatibility. No inferred mobile-only read events.
- Refresh inbox and response monitor after read audit succeeds, refresh read attribution on thread polls, ignore stale list responses. Read and answered remain separate. Unread styling updated.
- No database schema migration, SQL import, webhook changes or new environment variables. Existing query limits remain unchanged. Database index performance and MySQL SQL-mode compatibility require live testing.

## Deployment
1. Fresh database and persistent media backup; preserve backend and frontend v0.16.15 commits/branches for rollback.
2. Replace repository root files from each archive in its own main branch; do not upload actual .env or secrets. Deploy backend, check /health for 0.16.16, then deploy WhatsApp CRM frontend and hard-refresh.
3. Check chronological ordering, new inbound and outbound messages, mobile echoes, visible read audits, unread badges on parallel sessions and pending-response labels. Retest settings, consent, attachments and delivery status with authorised test recipients before live rollout.
4. Roll back code if needed; do not restore an old database unless necessary, since it would lose later records. Rotate exposed secrets separately.

## Local QA
See QA-v0.16.16.txt. SQL semantic fixture uses SQLite and adapts MySQL age/time expressions only for the monitor. Live MySQL, browser and Meta integration not exercised. The timestamp logic uses the existing stored created_at and assumes the existing server/database date handling is consistent.
