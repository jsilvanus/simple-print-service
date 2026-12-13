# Print vouchers (deacon vouchers)

A voucher lets someone print outside the catalogue, within a sheet quota and an expiry. A deacon
issues it on the admin page (`/admin`, section "Kuponit"). The holder enters the code and PIN on the
phone UI, which exchanges them for a short-lived token.

## Settings

| Variable | Meaning |
|---|---|
| `SIPSI_VOUCHER_SECRET` | HMAC key for voucher tokens (optional). Use a long random value, separate from the other keys. Without it the redeem route answers 404 and voucher tokens are not read. |

## Rules

- Code: 8 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (no 0, 1, I, L, O). Typed codes may use any case and hyphens.
- PIN: 6 digits. Stored only as a salted scrypt hash. Shown once, when the voucher is issued.
- Defaults: 50 sheets, 30 days. Limits: 1 to 500 sheets, 1 to 365 days.
- Purpose: optional free text, at most 200 characters. No names or member ids.
- Failed redeems give the same 401 text whatever the reason. The reason (unknown code, wrong PIN,
  revoked, expired, used up, locked) is only in the audit log.
- After 5 failed redeems for one code within 15 minutes, that code answers 429 until the oldest
  failure is 15 minutes old. Correct PINs are refused during the lock. The counter is in memory and
  starts again after a restart.
- A redeem gives a token valid for 15 minutes. Send it as `X-Voucher-Token` on `POST /api/v1/jobs`.
  A job under a voucher spends the voucher's sheets, not the phone or device hourly limit, and still
  counts against the global hourly cap. The spend and the job row are written in one transaction.
- A present but invalid or expired token is refused with 401. A voucher's own expiry, revocation and
  sheet count are checked at spend time too.
- Every issue, redeem, use, revoke and rejected attempt is written to the audit log (time, voucher,
  device scope, sheets, job id, reason).

## API

| Method and path | Who | Purpose |
|---|---|---|
| `POST /api/v1/vouchers/redeem` | public (rate limited per code) | `{ code, pin }` returns `{ token, expiresAt, sheetsLeft }` |
| `GET /api/v1/admin/vouchers` | admin | List with used, left and state. Never the PIN. |
| `POST /api/v1/admin/vouchers` | admin | `{ sheets?, expiresInDays?, purpose? }`. Returns `{ voucher, code, pin }` once. |
| `POST /api/v1/admin/vouchers/{id}/revoke` | admin | Revokes; its code and token stop working. |
| `GET /api/v1/admin/vouchers/audit?voucherId=` | admin | Audit entries, newest first. Without `voucherId`, the latest for all vouchers. |

The phone PDF upload that uses `request.voucher` is not part of this step.

## Data

Two tables: `vouchers` (no personal data; the PIN is a hash) and `voucher_audit`. `print_jobs` has a
nullable `voucher_id`. Audit entries hold the job id and the device scope (the phone session or
device id), as the job log does.
