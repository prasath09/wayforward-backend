# v0.16.14 — Production Readiness STAGING
Baseline: Hostinger v0.16.13, cumulative package. No SQL reimport or destructive migration required.

## Deployment
1. Preserve v0.16.13 backend and WhatsApp frontend commits, and take a current verified MySQL backup (including database-backed media), plus any separate file storage. Securely preserve environment configuration. Do not upload secrets to GitHub.
2. Restore WHATSAPP_MODE=test if needed; retain the current test-recipient list, coexistence IDs and WF_CYCLE_AUTOMATION=false. Upload package contents at repository root, main branch. Redeploy backend; verify /health reports 0.16.14. Update WhatsApp frontend for approved template UI and live mode label. Main CRM frontend unchanged.
3. Retest login, conversations, text/media, read/delivery status, mobile echoes, billing and notifications in test mode. Rotate previously exposed Meta token, app secret, verify token, database/admin credentials in coordination with existing integrations. Keep current HTTPS origins and webhook callback. Verify account IDs and webhook signature.
4. After the above checks, set WHATSAPP_MODE=production (not true), keep WHATSAPP_TEST_RECIPIENTS temporarily as rollback configuration (ignored in production), redeploy. Test with one consenting customer not on the test list. Then optionally clear WHATSAPP_TEST_RECIPIENTS. No mass messaging or automated cycle activation is introduced.
5. Rollback: first set WHATSAPP_MODE=test and restore allowlist, then redeploy v0.16.13 backend/frontend commit. Do not restore the database unless needed; restore can overwrite newer records.

## Behavior
- Shared CRM middleware accepts test and production; invalid modes fail closed. Diagnostic /api/whatsapp/test-send remains test-only, independent of normal CRM routes.
- Production text, media, approved templates, bill and payment reminders can target valid non-allowlisted direct-client numbers subject to existing scope/roles and explicit recorded opt-in. No consent bypass; record actual consent in Client Profile. Test text/media keep prior allowlist behavior; templates and billing retain consent requirements.
- Free-form text, media and billing retain the pre-existing conservative 23-hour application cutoff within the Meta 24-hour window. Newly received inbound messages store Meta timestamps instead of receipt times; older stored timestamps are unchanged. Send a fresh inbound message for production validation. Approved templates do not require an open free-form window. Existing approved template parser supports positional body text parameters, not dynamic headers/media/buttons/named variables. WhatsApp frontend exposes explicit approved template send in Admin Settings with selected customer, recorded consent, preview and confirmation; local saved text remains free-form.
- Signature verification unchanged; production normal messages/status events also validate WABA and phone metadata. Coexistence code unchanged. Unique message IDs and billing send-state safeguards retained; no blanket guarantee of exactly-once outbound submission, particularly after network uncertainty. Verify delivery before retrying.
- No mobile-read attribution invented: automatic mobile-only read event support remains deferred. Named-admin setup and emergency admin key behavior unchanged.

## QA and limitations
Local Node syntax checks, 15 policy/route fixture checks, existing media fixtures extended for production, and 15 coexistence fixture checks passed. Billing eligibility is source-checked, not exercised against live MySQL. No live Meta sends, Docker/HTTPS browser integration, database restoration or full CRM regression run. Production readiness is a staging candidate, not certification.
