# Admin sign-in (Tunnus)

The admin screen (`/admin`) and the admin API (`/api/v1/admin/*`) open only after a sign-in
through Tunnus (OpenID Connect, authorization code with PKCE). Without the settings below,
every admin route answers 403 and the server logs which setting is missing.

## Settings

| Variable | Meaning |
|---|---|
| `SIPSI_TUNNUS_ISSUER` | Tunnus issuer URL. Discovery is read from `<issuer>/.well-known/openid-configuration`. |
| `SIPSI_TUNNUS_CLIENT_ID` | Client id registered for SiPSi in Tunnus. |
| `SIPSI_TUNNUS_CLIENT_SECRET` | Client secret. Keep it in the environment, never in the repo. |
| `SIPSI_PUBLIC_URL` | Public origin of the service, e.g. `https://print.example`. The callback is `<origin>/api/auth/callback`, which must be registered in Tunnus. Use https in production: cookies are `Secure` then. |
| `SIPSI_ADMIN_GROUP` | Group claim that grants admin. Accounts without it are refused. |
| `SIPSI_SESSION_SECRET` | HMAC key for the state and session cookies, at least 32 characters. Separate from `SIPSI_LINK_SECRET`. Rotating it signs everyone out. |
| `SIPSI_LINK_SECRET` | HMAC key for signed leaflet links (optional). |
| `WORK_BACKEND` | PDF page count and rendering: `local` (default, poppler on this host; start-up fails if poppler is missing) or `fleet` (fffleet `pdf` jobs). |
| `FFFLEET_URL`, `FFFLEET_CLIENT_ID`, `FFFLEET_CLIENT_SECRET` | Needed with `WORK_BACKEND=fleet`. The fleet worker fetches each PDF through a signed link on `SIPSI_PUBLIC_URL`, which needs `SIPSI_LINK_SECRET`. Fleet failures are not retried locally. |

## Flow

1. `GET /admin/login` sets a 10-minute state cookie (state, nonce, PKCE verifier, signed) and redirects to Tunnus.
2. Tunnus redirects to `GET /api/auth/callback?code&state`. The state must match the cookie. The code is exchanged at the token endpoint, the ID token is checked (RS256 signature against the issuer's JWKS, issuer, audience, expiry, nonce) and the group claim must contain `SIPSI_ADMIN_GROUP`.
3. On success the browser gets `sipsi_admin`, a signed `HttpOnly`, `SameSite=Lax` session cookie valid for 8 hours, and is sent to `/admin`.
4. `POST /admin/logout` clears it.

Failures are logged with the reason and answered with a plain 403; the response never says why.

## Status

Built and tested against a fake issuer only (`packages/server/test/admin-auth.test.js`). Not yet
checked against the real Tunnus issuer or client registration.

## Leaflets

The `/admin` page has an "Esitteet" section for the leaflet library. It lists every leaflet,
including inactive ones, with its thumbnail, state and page count. From there an admin can:

- create a leaflet (title, description, printing mode); it is added last in the display order;
- upload or replace its PDF (one row, one file, same size limit as the API);
- switch it on or off, or delete it (a leaflet that print jobs refer to cannot be deleted, 409);
- move it up or down. The page saves the whole order at once.

The same operations are on `/api/v1/admin/leaflets` (list, create), `/api/v1/admin/leaflets/{id}`
(patch, delete), `/api/v1/admin/leaflets/{id}/pdf` (PUT, multipart field `file`) and
`/api/v1/admin/leaflets/order` (PUT, body `{ "ids": [...] }`). Like the device routes, they answer
403 without an admin session.

Display order: each leaflet has a `position`. The public list (`/api/v1/leaflets`) and the admin
list are sorted by position, then by creation time. The order endpoint gives the listed ids
positions 1 to n, in that order. Leaflets not listed follow in their current order. An unknown
or repeated id is refused with 400 and nothing changes. Leaflets created before this feature
have position 0 and keep their creation order.

## Job log and supplies

The `/admin` page has two more sections.

**Tulostusloki** lists every print job, from all phones and devices, newest first. Times are UTC.
A status filter narrows the list, and "Lataa lisää" loads the next page. An admin can cancel a
job that is still queued (Peru). A job that has already been sent to a print agent, or that is
printing, done or failed, cannot be cancelled (409).

**Tarvikkeet** shows, per device, whether it is online (it holds an open agent connection), the
printer state, and the toner or ink markers with their levels. Markers at 15 percent or below are
named in a "Vähissä" line. A report older than 15 minutes is marked as stale. Revoked devices are
left out.

The same data is on the admin API, which answers 403 without an admin session:

- `GET /api/v1/admin/jobs?status=&leafletId=&scope=&limit=&before=`: `limit` is 1 to 200 (default
  50). `before` is the `nextBefore` of the previous page, or omitted for the first page. The
  response is `{ items, nextBefore }`, where `nextBefore` is `null` on the last page. Items carry
  `leafletTitle` and `scope`. The public job responses (`/api/v1/jobs`) do not.
- `POST /api/v1/admin/jobs/{id}/cancel`: returns the cancelled job, 409 when it is not queued or
  has already been sent to a printer, 404 for an unknown id.
- `GET /api/v1/admin/supplies`: `{ items }`, one entry per device with `id`, `name`, `lastSeenAt`,
  `online`, `printer`, `markers`, `suppliesAt` and `low` (the names of the low markers).
