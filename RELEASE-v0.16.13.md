# Wayforward v0.16.13 STAGING — mobile coexistence integration

Base: the supplied Hostinger v0.16.12 STAGING backend. No production-mode change. The previously approved v0.16.10 baseline is not replaced by this untested candidate.

## Changes
- Signed `smb_message_echoes` for the exact configured WABA and phone ID are normalized using the recipient (`to`) and projected as outbound into `whatsapp_messages`, alongside existing capture records.
- The original epoch is stored in the regular chat and reply audit using MySQL `FROM_UNIXTIME`. Chats sort by timestamp and ID. Duplicate message IDs do not overwrite existing delivery status, body, audit, or conversation identity. Existing CRM sends and inbound messages keep their existing flow.
- Newly projected mobile messages receive `MOBILE_APP` audit attribution with actor `WhatsApp Business mobile` (not an identified staff member). Main CRM already displays this actor; the optional matching WhatsApp frontend package shows a mobile label.
- Media with a valid numeric Meta media ID is queued through the existing media worker with existing size limits; actual download availability is subject to Meta and must be tested.
- The event capture, chat projection, audit, and media queue write share one transaction. Retry is safe. Response monitor compares reply timestamps to avoid incorrectly clearing later unanswered messages during old echo recovery.
- Diagnostics log field and outcome only: `capture_disabled`, `configuration_missing`, `waba_mismatch`, `phone_id_mismatch`, `dashboard_sample_not_projected`, `captured`, `storage_failed`, `replay_complete`. No new message-body or credential logging. Strict signature/account validation retained.
- `GET /api/wayforward/coexistence/status` retains administrator-only capture counts. New `POST /api/wayforward/coexistence/replay` is authenticated, administrator-only, restricted by existing request-origin checks, and processes up to 100 stored mobile messages per request. It never sends a WhatsApp message. It accepts JSON `{ "after": "" }`; pass returned `nextCursor` as `after` to continue, until null. Do not replay until backup and live echo retest pass. History and contact events remain capture-only; edit/revoke/reaction events are captured but not projected into chats. No automatic historical import.

## Deploy
1. Securely back up the existing database and keep the deployed v0.16.12 commit available for rollback. Rotate exposed credentials, coordinating Meta secret/token and callback verify token changes with all existing integrations. Use secure SSH tunnel or HTTPS for admin configuration.
2. Upload extracted backend contents to existing private `wayforward-backend` repository root; do not upload a filled .env or the ZIP. Retain Coolify install/build/start commands and existing DB variables. No destructive SQL import or manual migration required. Existing table definitions are reused.
3. Keep `WHATSAPP_MODE=test`, `WF_CYCLE_AUTOMATION=false`, and the existing test recipient allowlist. Keep `WF_COEXISTENCE_CAPTURE=true`, `WF_COEXISTENCE_PHONE_ID` and `WF_COEXISTENCE_WABA_ID` set to the actual registered IDs, runtime-enabled. `.env.example` contains placeholders and defaults; do not replace working variables with its values.
4. Redeploy backend. Verify runtime logs and `/health` (version 0.16.13). Existing frontends can display new outbound messages without replacement. Optionally upload matching v0.16.13 WhatsApp frontend ZIP to `wayforward-whatsapp-crm-hostinger` and redeploy (keep Dockerfile, port 80 and HTTPS public URL environment variables). Main CRM frontend remains unchanged.
5. Send a fresh text directly from the office WhatsApp Business mobile app to the authorised test number. Check logs for `[WF COEXISTENCE]` and `outcome: 'captured'`, `inserted: 1` and confirm the message appears once in the correct CRM conversation. Test a second text, CRM-to-mobile echo, media, inbound, outbound, read status, and response reminders. The Meta dashboard dummy sample may log `waba_mismatch` or `phone_id_mismatch`; it is intentionally not imported.
6. If capture works, optionally recover old stored mobile rows with the authenticated replay endpoint. From the logged-in WhatsApp CRM browser console:

```js
const api = 'https://api.wayforward360.tech/api/wayforward/coexistence';
const status = await fetch(api+'/status',{credentials:'include',cache:'no-store'}).then(r=>r.json());
console.log(status);
// Explicit recovery after backup and live retest:
const result = await fetch(api+'/replay',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({after:''})}).then(r=>r.json());
console.log(result);
// Repeat with result.nextCursor if non-null. Never send a real message to recover old rows.
```

If actual mobile sends yield no coexistence diagnostics, investigate Meta event delivery and WABA/number eligibility. If logs report captured with zero normalized messages, inspect a sanitized payload and update normalization. If `storage_failed`, inspect database code and retry; no number deregistration or webhook URL changes.

## Verification limits
- `node qa-v1613-coexistence.mjs`: synthetic in-memory SQL contract tests, not real MySQL or Meta traffic. Tests cover normalization, capture, duplicates, status preservation, media queue, transaction rollback/retry, rejected IDs, unsupported revoke, timestamp guard, replay, role checks and history exclusion.
- Syntax checks for all bundled backend JS/MJS and optional frontend JS plus shell script passed. No live MySQL, Docker, browser, Meta API, signature end-to-end or full CRM regression was run here. The new timestamp ordering/alert queries need integration tests. Actual mobile event delivery is still unverified.
- Production-ready sending, historical chat import, contact merging, edit/revoke/reaction rendering, general CRM tests and credential rotation remain separate tasks. Keep staging restrictions.
