# v0.16.15 STAGING — Admin Settings and Service Reply Consent

Baseline: cumulative Hostinger v0.16.14 STAGING. Backend + WhatsApp frontend update required; Main CRM frontend unchanged.

## Changes
- Move Admin Settings dialog out of the hidden New Job container in both UI variants. Three tabs: Reminders, Templates, Coexistence.
- Dedicated authenticated administrator GET/POST `/api/wayforward/response-monitor/settings`. The signed-in administrator supplies the audit identity, not browser input. Update and audit insertion share a transaction. Existing tables and minute bounds retained (1–120, 1–10080).
- Load settings on opening/reloading only. Background monitoring cannot overwrite unsaved fields. Escalation accepts minutes or hours, converted to whole minutes. Save errors retain draft, close confirms discarding edits.
- Production customer-initiated text and media replies may proceed without a separate consent row when a recent inbound message opens the existing conservative 23-hour window. Existing explicitly negative/withdrawn consent rows block the reply; no consent row is created automatically. Test mode retains its allowlist and prior behavior. Existing role/scope checks and media upload revalidation retained. Business-initiated templates, bills and payment reminders retain recorded consent checks. Use the service-reply composer for relevant customer-requested replies, not unsolicited promotions.
- No change to coexistence event ingestion, named admin authentication, database schema, domains, webhook or environment settings. Automatic mobile-only read attribution remains deferred.

## QA
- `node qa-v1615-production.mjs`: 21 mocked policy/route checks passed.
- `node qa-v1615-settings.mjs`: 7 mocked settings route checks passed.
- `node qa-v1613-coexistence.mjs`: 15 fixture checks passed.
- `node --check` all backend and WhatsApp UI JavaScript passed; HTML structural check confirmed standalone settings dialog in both variants.
- Browser execution blocked by environment policy; live browser behavior, MySQL transactions, Docker and Meta delivery require staging retest. Historical `qa-v1614-production.mjs` predates the intentional missing-consent reply change; use the v0.16.15 fixture for current policy.

## Deployment
1. Fresh database, media and secure environment backups; preserve v0.16.14 backend and frontend commits/branches for rollback.
2. Upload complete cumulative ZIP contents to each existing repository main branch. Deploy backend first, then WhatsApp frontend. Check health version 0.16.15. Keep current origins and coexistence config. No SQL reimport.
3. Initially retest with authorized test recipient in test mode. Rotate all previously exposed credentials before using production mode. Test production with a consenting or customer-initiated authorized test conversation and no actual customer data in diagnostics. Keep scheduled cycle automation disabled until approved.
4. Hard refresh browser, open settings as named admin, edit both intervals, change tabs, wait through a monitor refresh, save, reopen and confirm persisted values. Check employee denial, reminder and escalation emission, template and coexistence diagnostics. Test recent inbound service replies with no consent record, explicit opt-out blocking, expired window, template consent, media, and both directions of mobile synchronization. Restore original reminder settings after testing.
