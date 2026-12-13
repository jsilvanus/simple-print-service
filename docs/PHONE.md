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

- Heading "Esitteet – esite N/M" (the count is live and polite). Under it, one small dot per leaflet
  (44 px touch targets, the active dot has `aria-current`) picks the leaflet. Dots are named "Esite N: <title>".
- Pause/play icon button next to the dots (`aria-pressed`, name "Sivujen kierto päällä/pois"): turns the
  automatic page rotation of the visible leaflet on and off. On by default.
- Rotation: a leaflet with more than one page turns its pages every 4 s (`GET /api/v1/leaflets/:id/pages/:n/image`,
  n from 1; a page that fails to load shows the thumbnail). Each turn is a short slide-and-fade of 500 ms.
  Single-page leaflets show the cover. Rotation pauses while the pointer is over the carousel, while focus
  is inside it, while the print dialog or the voucher dialog is open, and while the page is in the background.
  It stops entirely when the rotation toggle is off or "Vähennä liikettä" is on. The page position is
  announced only after a manual change of leaflet; during rotation it is silent (`aria-live="off"`).
- Leaflets change only by hand: Edellinen/Seuraava (one row, both buttons equal, also at 320 px and in big
  text mode), the dots, the arrow keys, or "Kaikki esitteet". There is no automatic switching between leaflets.
- "Tulosta tämä esite" is the large full-width primary button (56 px high) under the row. "Tallenna PDF
  puhelimeen" is a quiet link under it. "Kaikki esitteet" is a secondary button at the bottom of the landing view.
- Accessibility toggles at the top, remembered on the device (local storage, with an in-memory fallback when
  storage is blocked):
  - "Suuri kontrasti" (high contrast) and "Suuri teksti" (big text).
  - "Vähennä liikettä" (reduce motion): stops the page rotation and switches off all transitions and
    animations (a class on `<html>`). Its default is on when the device asks for reduced motion
    (`prefers-reduced-motion`); a saved choice wins.
  - "Aaltotausta" (wave background, off by default): a calm light-blue wave pattern behind the page, on
    the body; the header and the main content sit on a near-opaque panel. It is ignored under high
    contrast: the button is then disabled and a note says so.
- Print dialog: copies 1 to 10, colour yes or no, the job status (polled from `GET /api/v1/jobs/:id`).
- Vouchers (only when `SIPSI_VOUCHER_SECRET` is set): a small, muted ticket icon at the very bottom of the
  page (name "Kuponki") opens a dialog with the redeem form. Code and PIN go to `POST /api/v1/vouchers/redeem`;
  the token is kept in `sessionStorage` and sent as `X-Voucher-Token` on print jobs. Nothing about vouchers is
  visible in the page body.
- "Tulosta oma PDF" (only with a voucher and `SIPSI_PHONE_PDF_UPLOAD=on`): inside the voucher dialog, a PDF from
  the phone, see [VOUCHERS.md](VOUCHERS.md#upload-pdf-from-the-phone). The section is hidden until `GET /api/v1/vouchers/config`
  says upload is on and a token is held.
- Tablet kiosk: the same page at `?kiosk=1` resets to the first leaflet after 60 s without interaction
  (with a valid `return`, see below, it goes back to that address instead). The reset also closes any open
  dialog and turns the rotation toggle back on.
- Content Security Policy: `default-src 'none'`, scripts and styles only with the per-response nonce, and
  `img-src 'self' data:` (the data: part is for the wave background only). No `unsafe-inline`.

## Deep link parameters

The sticker URL takes three optional query parameters. They are read by the page script only; the server
ignores them. Sissi (digital signage) uses them for tap-to-print.

| Parameter | Meaning |
| --- | --- |
| `leaflet=<id>` | After the leaflets load, the carousel jumps to that leaflet and its print dialog opens (focus goes into the dialog, the result line is announced). The id is only a lookup key. An unknown or inactive id shows "Esitettä ei löytynyt" in the live region and the normal landing view. |
| `kiosk=1` | Kiosk mode: 60 s without interaction resets the page (see above). |
| `return=<url>` | Where to go back to. Used only when it passes the strict check below; otherwise it is ignored. |

Example: `<SIPSI_PUBLIC_URL>/p/<token>?leaflet=<leaflet id>&kiosk=1&return=https%3A%2F%2Fsissi.example.org%2Fscreen%2F1`

Rules for `return` (`safeReturnUrl` in `packages/server/src/phone-return.js`, the same source runs in the page):

- At most 2048 characters, no spaces or control characters.
- Parsed as an absolute URL; only `http:` and `https:` are accepted (`javascript:`, `data:` and others are ignored).
- No credentials: a user name or password before the host is refused.
- The page keeps the normalised URL and nothing else from it.

With a valid `return`:

- A **Takaisin** link (44 px, at the top of the page) is shown in every mode.
- Kiosk mode: after 60 s without interaction the page navigates to `return` (instead of resetting to the first leaflet).
- Kiosk mode, after a successful print: the job status stays on screen, and the page navigates to `return`
  after 30 s without interaction. It does not navigate at once.

A plain location change is used, so the Content-Security-Policy is unchanged; no `navigate-to` or `form-action`
change is needed.
- The PDF download uses a signed link of five minutes (`GET /api/v1/phone/leaflets/:id/download-link`) when
  `SIPSI_LINK_SECRET` is set, else the plain PDF endpoint.

## Tests

`packages/server/test/sticker.test.js`, `phone-session.test.js`, `phone-page.test.js`, `phone-carousel.test.js`,
`rate-limit.test.js` and `limits.test.js`. The return address rules are tested in `phone-page.test.js` as well.
The carousel arithmetic (page and dot index, rotation rule, labels) is in `phone-carousel.test.js`; the page
script is checked to compile for every option combination.
