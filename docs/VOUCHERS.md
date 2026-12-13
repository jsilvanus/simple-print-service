# Print vouchers (deacon vouchers)

A voucher lets someone print outside the catalogue, within a sheet quota and an expiry. A deacon
issues it on the admin page (`/admin`, section "Kuponit"). The holder enters the code and PIN on the
phone UI, which exchanges them for a short-lived token.

## Settings

| Variable | Meaning |
|---|---|
| `SIPSI_VOUCHER_SECRET` | HMAC key for voucher tokens (optional). Use a long random value, separate from the other keys. Without it the redeem route answers 404 and voucher tokens are not read. |
| `SIPSI_PHONE_PDF_UPLOAD` | Set to `on` to allow PDF upload with a voucher. Default off: the upload route answers 404. |
| `SIPSI_MAX_VOUCHER_PDF_BYTES` | Largest uploaded PDF, default 10 MB. It cannot be larger than the multipart limit `SIPSI_MAX_PDF_BYTES` (default 20 MB), which is checked first. |
| `SIPSI_MAX_VOUCHER_PDF_PAGES` | Most pages in an uploaded PDF, default 20. |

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

| `GET /api/v1/vouchers/config` | public | `{ redeem, upload }`: which voucher features are on. The phone page reads it. |
| `POST /api/v1/vouchers/print` | phone session or device, and `X-Voucher-Token` | Uploads a PDF to print (see Upload). 404 unless `SIPSI_PHONE_PDF_UPLOAD=on`. |

## Upload (PDF from the phone)

Only with a voucher. The holder redeems the code and PIN on the phone page; a section "Tulosta oma PDF"
then appears. Choose a PDF, the copies (1 to 10, query `copies`) and the colour (query `color=true|false`).

- `POST /api/v1/vouchers/print?copies=2&color=true` with the PDF as multipart field `file`. The
  query string keeps the multipart field count at zero. Filename and content type are not used.
- Checks, in order: the feature is on (404); a phone session or device token (401); a valid voucher token
  (403 without one, 401 if invalid); copies and colour; the file is no larger than
  `SIPSI_MAX_VOUCHER_PDF_BYTES` (413); the bytes start with `%PDF-` (400); the page count can be read
  and is at most `SIPSI_MAX_VOUCHER_PDF_PAGES` (400).
- Sheets are pages times copies (one-sided). They must fit the voucher's remaining sheets (403) and the
  global hourly cap (429). Voucher uploads skip the phone and device limits, as for other voucher jobs.
- The PDF is stored as a hidden leaflet: inactive, tagged `voucher-upload`, titled `Kuponki` and the first
  eight characters of the voucher id, one-sided. The job and the agent work as for any leaflet, and the
  agent fetches the PDF through the signed link. The job and the leaflet are created in one step with the
  voucher spend (`use` audit row with the job id and the device scope). A refused upload leaves no leaflet,
  file or job behind.
- The public routes never serve these PDFs (404). The admin leaflet list hides them unless
  `?includeVoucherUploads=true`.

### Retention

Every hour, and once at start-up, the server removes voucher uploads older than 24 hours whose jobs are
finished (DONE, FAILED or CANCELLED). A leaflet that no job refers to is deleted. A leaflet that a job
refers to keeps its row, because `print_jobs` refers to it, and loses its PDF and thumbnail. Uploads with a
queued or printing job are not touched. The filename is never stored, so nothing personal is kept with the PDF.

## Data

Two tables: `vouchers` (no personal data; the PIN is a hash) and `voucher_audit`. `print_jobs` has a
nullable `voucher_id`. Audit entries hold the job id and the device scope (the phone session or
device id), as the job log does.
