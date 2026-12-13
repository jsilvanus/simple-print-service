# Service callers (Tunnus service tokens)

Parish services (a slide tool, the Pi apps, a script) can print without a person at a phone. Each one
is a Tunnus service client (OAuth `client_credentials`) and sends a short-lived access token as
`Authorization: Bearer <token>`. The plan and the decisions are in `docs/service-tokens-plan.md`
(sections 3.4 to 3.6 and the server part of 3.8). This page is the operator's reference.

Nothing secret is in this repository. Client ids, secrets and the real resource URI belong in the
deploy configuration.

## Environment

| Variable | Meaning |
|---|---|
| `SIPSI_TUNNUS_ISSUER` | Tunnus issuer. Service tokens are verified against its JWKS (same setting as admin sign-in). Without it service tokens are refused. |
| `SIPSI_SERVICE_RESOURCE` | The resource URI of SiPSi. It must be the audience (`aud`) of the service tokens. Unset: service tokens are refused (401). |
| `SIPSI_SERVICE_PRINTING` | `on` (default) or `off`. `off` is the hard kill switch: every service caller gets 503. Phones and devices are not affected. Anything other than `on` or `off` stops the server at start-up. |
| `SIPSI_AUDIT_RETENTION_DAYS` | How long audit rows are kept (default 90). Purged hourly. |

The admin page ("Palvelut") shows the kill switch state, but the switch itself is only the environment
variable, so it cannot be flipped by someone who only has the admin sign-in.

## What the Tunnus service client records need

One Tunnus client per caller (for example `sissi`, `pitimer`, `piprogram`, `saarnavideo`). Never share
a client between callers: revoking one must not stop the others.

- Grant type: `client_credentials` only, with a client secret.
- `allowed_resources`: exactly `SIPSI_SERVICE_RESOURCE`.
- `scope`: the grants this caller needs, from the grammar below. Give the narrowest set. A submit-only
  caller needs `print:submit:default` (or `print:submit`); a status display needs `print:read`.
- Token lifetime: 10 minutes, no refresh. A revoked client stops working within 10 minutes.
- The token carries `client_id`, `aud`, `sub` (= the client id) and `scope`, and no user claims
  (`groups`, `email`, `preferred_username` are refused). A person's token can never print as a service.

### Scope grammar

`print:<action>[:<printer>]`

- Actions: `submit` (create and read own jobs), `read` (leaflet list for services), `generate`, `admin`
  (reserved, not used yet).
- `print:submit` is the same as `print:submit:*` (every printer). `print:submit:default` is the one
  printer there is today. Printer ids are lowercase `a-z 0-9 -`, at most 32 characters.
- A grant that does not match this grammar grants nothing. A grant for another printer (for example
  `print:submit:hall`) is refused with 403 on the default printer.

## API for service callers

- `POST /api/v1/jobs` with `{ leafletId, copies?, color? }` and the headers `Authorization: Bearer ...`
  and `Idempotency-Key: <1 to 128 visible characters>`. Needs `print:submit`. Answers:
  - `201` with the job: queued.
  - `200` with the original job: a repeat of an earlier key within 24 hours. Nothing is queued or charged again.
  - `400` missing or invalid Idempotency-Key, or a bad body.
  - `401` no valid token (the reason is never given).
  - `403` `{"error":"scope"}` when the grant is missing; `{"error":"leaflet not allowed for services"}` when the leaflet is not flagged `serviceAllowed`.
  - `429` quota or queue: `Retry-After` in seconds, and `details` with `limit`, `used` and `reason`.
  - `503` the kill switch is on.
- `GET /api/v1/jobs` and `GET /api/v1/jobs/:id`: the caller's own jobs (`print:submit`).
- `GET /api/v1/service/leaflets`: the leaflets that services may print (`print:read`).

Retry rule for callers: send the same `Idempotency-Key` on every retry of one print request. Use a new
key for each new print. On `429`, wait `Retry-After` seconds.

## Limits

Sheets are counted as copies. Defaults (admin page "Rajat", `PUT /api/v1/admin/limits`):

| Setting | Default | Meaning |
|---|---|---|
| `servicePerHour` | 30 | Sheets per hour for each service client |
| `servicePerDay` | 100 | Sheets per 24 hours for each service client |
| `serviceTotalPerHour` | 40 | Sheets per hour for all service clients together |
| `globalPerHour` | 60 | Everyone, phones and devices included (unchanged) |

Services together may use at most 40 of the 60 hourly sheets, so phones keep the rest of the printer.
A per-client override (admin page "Palvelut", `PUT /api/v1/admin/services/:clientId/limits`, both
values optional, `null` removes one) replaces `servicePerHour` and `servicePerDay` for that client.

A service client may have at most 20 jobs waiting (`QUEUED`). Beyond that it gets `429` with
`details.reason = "queue"`, so a stuck printer does not pile up jobs.

## Leaflets

A leaflet is printable by services only when the admin sets `serviceAllowed` (off by default), in the
leaflet list on the admin page or with `PATCH /api/v1/admin/leaflets/:id`. A stolen token therefore
cannot print the whole catalogue.

## Audit

Table `audit_log`, read by the admin at `GET /api/v1/admin/audit` (`actorType`, `limit`, `before`).
Actions:

- `job.create`: a service job, with client id, job id, sheets and the token id (`jti`).
- `job.refused.quota`: a service job refused by a quota or the queue guard, with the reason.
- `job.refused.scope`: a service call without the grant, with the grant it needed.
- `token.rejected`: a rejected token, with the reason. At most one line per client per minute.

Rows hold client ids and token ids, never a person's name. Phone refusals are not written here.
Each print job also records its `actor` (`service:<client_id>`, `device:<id>` or `phone`), shown in
the admin job log.

## Not in this version

- The discovery entry and heartbeat (plan 3.3), the `@sipsi/client` wrapper (plan 3.7), and the
  printers table (plan 3.8 beyond the scope format): one printer, id `default`.
- Free PDF upload by a service: stays voucher-only for people.
