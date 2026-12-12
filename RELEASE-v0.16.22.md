# Wayforward CRM v0.16.22 — Global attachment monitoring

Baseline: backend and WhatsApp CRM v0.16.21. Main CRM remains v0.16.16. Existing data and MySQL media storage retained; no SQL import or reset. Deploy backend first and verify `/health`, then deploy WhatsApp frontend and hard-refresh. Keep existing Coolify environment and production messaging policy unchanged. Back up database and both repositories first. Retain previous ZIPs for rollback.

## Admin usage
Sign in as administrator and select **Attachments** in the header. Dashboard refreshes every five seconds while open. Global counts and storage show the existing media register; filters affect the paginated table, not totals. Use status, mobile, MIME family, direction, mobile-app source and date filters. Dates use the existing database timestamp convention. Active worker is the current download in this backend process; pending includes the active record. Overdue means a pending record whose next attempt is more than ten minutes overdue, not proof of a stuck network request. Existing worker automatically picks up due pending records after restart.

Retry failed or recover overdue records in audited batches of up to 500; repeat only as needed after reviewing errors. Single retry, preview, private download, audit history and confirmed deletion use existing file routes. Classified Main CRM documents retain their existing deletion restrictions. Same-client duplicate counts indicate matching stored SHA-256 hashes, not duplicate messages. Unknown source is not guessed. CSV exports failures/errors on the currently visible page only; handle reports confidentially. Storage counts READY bytes against the existing configured quota (not physical MySQL disk usage); warning at 80%.

## Verification
Node syntax checks passed for backend and frontend JS. Mock admin authorization, invalid input, parameter binding, pagination and bulk retry audit tests passed. Existing mocked media fetch, send, consent and coexistence tests passed. No live MySQL, Meta, browser or Coolify acceptance test performed. Single backend worker recommended (active tracking is process-local). No claim of recovering expired Meta media. Global duplicate matching may become costly on large registers; benchmark in production before increasing polling volume.

## Acceptance tests
1. Admin can open dashboard; employee cannot open it or call monitor APIs (403).
2. Compare counts and storage with known existing records; filter and paginate.
3. Receive image, send mobile image, paste screenshot and send; verify existing chat and Documents behavior.
4. Retry a known failed record and inspect history; check overdue queue recovery. Verify no duplicate message or lost bytes.
5. Preview/download ready file; test deletion only with a disposable unclassified file. Verify classified file remains protected.
6. Verify 5-second refresh, CSV page export and storage warning; inspect backend logs for SQL errors.

Rollback: redeploy v0.16.21 backend and frontend. No schema changes introduced. Do not restore an old database merely to roll back code; preserve intervening real data.
