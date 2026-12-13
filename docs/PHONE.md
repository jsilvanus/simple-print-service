# Phone printing

Phones print from the sticker page. A QR sticker on the premises opens the phone-first page
(Finnish, WCAG 2.2 AA). The phone never talks to the printer: it creates a print job, and the agent
prints it, as for every job.

## Sticker URL

- The sticker URL is `<SIPSI_PUBLIC_URL>/p/<token>`. The token is created on the first start and kept
  in the `settings` table (`sticker_token`).
- The admin page, section **Tarra**, shows the URL, copies it (make a QR code from it with any
  generator) and rotates it. Rotating ends the old URL at once (404) and ends every phone session.
- API: `GET /api/v1/admin/sticker` (token and URL), `POST /api/v1/admin/sticker/rotate`.

## Phone sessions

- `GET /p/<token>` serves the page and sets the `sipsi_phone` cookie: HttpOnly, SameSite=Lax, two hours,
  Secure when `SIPSI_PUBLIC_URL` is https. Each page view makes a new session.
- The cookie value is random id, expiry and an HMAC (`SIPSI_SESSION_SECRET`) over the id, the expiry
  and the current sticker token. A forged, expired or rotated cookie is not a session.
- Without `SIPSI_SESSION_SECRET` no cookie is set and phones cannot print.
- Devices (kiosk or tablet) send their device token as `Authorization: Bearer <token>`; that gives the
  device scope. Job routes answer 401 without a session or a device token.

## Limits

Sheets per hour, changed by the admin in section **Rajat** or with `GET`/`PUT /api/v1/admin/limits`:

| Setting | Default | Counts |
| --- | --- | --- |
| `phonePerHour` | 10 | sheets from one phone session |
| `devicePerHour` | 20 | sheets from one device |
| `globalPerHour` | 60 | sheets from everything |

Every check reads the current values. A value of 0 stops printing for that part. Voucher jobs skip the
phone and device limits but still count against `globalPerHour`.

## Rate limit

`/p/*` and `POST /api/v1/jobs` allow 60 requests per minute per client address (`SIPSI_RATE_LIMIT_PER_MINUTE`).
Past that, 429 with `Retry-After`. The counter is in memory, per process. Behind a reverse proxy set
`SIPSI_TRUST_PROXY=1`, so the client address comes from `X-Forwarded-For` and not from the proxy.

## Page

- Landing view: carousel of active leaflets (previous and next, keyboard arrows, auto-advance off by
  default and pausable), "Tulosta tämä esite", "Tallenna PDF puhelimeen", and the gallery button at the bottom.
- Accessibility toggles at the top: high contrast and big text, remembered on the device (local storage,
  with an in-memory fallback when storage is blocked).
- Print dialog: copies 1 to 10, colour yes or no, the job status (polled from `GET /api/v1/jobs/:id`).
- Vouchers (only when `SIPSI_VOUCHER_SECRET` is set): code and PIN go to `POST /api/v1/vouchers/redeem`;
  the token is kept in `sessionStorage` and sent as `X-Voucher-Token` on print jobs.
- "Tulosta oma PDF" (only with a voucher in use and `SIPSI_PHONE_PDF_UPLOAD=on`): a PDF from the phone,
  see [VOUCHERS.md](VOUCHERS.md#upload-pdf-from-the-phone). The section is hidden until `GET /api/v1/vouchers/config`
  says upload is on and a token is held.
- Tablet kiosk: the same page at `?kiosk=1` resets to the first leaflet after 60 s without interaction.
- The PDF download uses a signed link of five minutes (`GET /api/v1/phone/leaflets/:id/download-link`) when
  `SIPSI_LINK_SECRET` is set, else the plain PDF endpoint.

## Tests

`packages/server/test/sticker.test.js`, `phone-session.test.js`, `phone-page.test.js`, `rate-limit.test.js`
and `limits.test.js`.
