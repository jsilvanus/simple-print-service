# Plan: service tokens for automatic print jobs

Status: PLAN only (2026-11-30). No code, nothing deployed. Depends on Tunnus PR 40 (`jsilvanus/tunnus`, branch `claude/project-thread-ay544r`: client credentials for service clients, per-client `scope` and `allowed_resources`, `createServiceTokenSource`, `createTokenVerifier`, discovery `fresh`). Items marked [V] were read in the repos; the rest are proposals.

## 1. Goal

Let parish services print without a person at a phone: Sissi (a slide with a `printId`, a scheduled sheet), the Pi apps (piprogram, pitimer, pigateway), saarnavideo or a script (church-year sheet, service order after a render). They call SiPSi with a short-lived Tunnus service token instead of a phone session. People keep using the phone UI and admin sign-in; this plan does not touch either.

## 2. What exists today [V]

- SiPSi jobs are created at `POST /api/v1/jobs` (`{leafletId, copies?, color?}`); the caller is a **scope** string, `phone:<session>` or `device:<id>`, from `resolveScope`. No scope means 401.
- `quota.js`: per-scope hourly sheets (phone 10, device 20), one global cap (60), counted from `print_jobs`. Default scope limit picks by `phone:` prefix, otherwise the device limit.
- `device_tokens` are for agents (the outbound WebSocket), hashed, revocable. They are not API callers and stay that way.
- Admin sign-in is Tunnus OIDC code flow with the client `sipsi`. Group claim `SIPSI_ADMIN_GROUP`.
- No audit table; `print_jobs` has no "who" beyond `scope`.
- Tunnus (PR 40): service clients have `grant_types` exactly `["client_credentials"]`, secret auth, `scope`, non-empty `allowed_resources`; 10 min RS256 JWT with `aud`, `scope`, `client_id`, `sub` = client id, no user claims. **Allowed service scopes are a fixed list in `src/oidc/serviceScopes.js` (`stt:*` only).**

## 3. Design

### 3.1 Who calls

One Tunnus service client per caller, never shared: `sissi`, `pitimer`, `piprogram`, `saarnavideo` (names are the client ids). Each has `allowed_resources` = the SiPSi resource URI and `scope` limited to what it needs. Revoking or rotating one client leaves the others working. Tokens live 10 minutes and there is no refresh, so revocation takes effect within 10 minutes without extra machinery.

### 3.2 Scopes

| Scope | Allows |
|---|---|
| `print:submit` | `POST /api/v1/jobs` for catalogue leaflets, and `GET` of the caller's own jobs |
| `print:generate` | Submit a generated sheet (church-year sheet, event list) once task 9 exists. Kept apart so a signage client can reprint leaflets without being able to render arbitrary content |
| `print:read` | Read supplies, queue length and leaflet list (status displays) |
| `print:admin` | Not issued to services in v1 (admin stays a person). Reserved name only |

Not offered: free PDF upload by a service. That path stays voucher-only, as in `docs/plan.md`. A service that needs a one-off document gets a leaflet added by an admin, or waits for `print:generate`.

Tunnus change needed (small, separate PR in `jsilvanus/tunnus`): add `print:submit`, `print:generate`, `print:read` (and `print:admin` reserved) to `SERVICE_SCOPES`, plus a `print` discovery service type (`SERVICE_TYPES.PRINT`) and OpenAPI/doc entries, following the `stt` pattern. Question 1 below: make that list configurable instead of fixed, since each new capability needs a Tunnus release otherwise.

### 3.3 Discovery entry

SiPSi registers itself (self-registration with its own client, as the relay does for `stt`): `type: "print"`, `endpoint_url` = the public API base (`.../sipsi/api/v1`), `auth: { type: "oidc", resource: "<sipsi resource URI>", scope: "print:submit", grant: "client_credentials" }`, heartbeat with `metadata.state` `ok` or `unavailable` (agent offline, out of paper or toner). Consumers use `fetchDiscoveryCatalog({ type: "print", freshSeconds: 120 })` and `createServiceTokenSource(...).getToken(entry)`, so no one hard-codes the SiPSi URL. The entry carries no secrets and no leaflet data.

### 3.4 Verifying in SiPSi

Use `createTokenVerifier` from Tunnus (JWKS cache, issuer, audience, expiry, scope) in a Fastify `onRequest` hook, for requests with `Authorization: Bearer`. Rules:

- Accept only access tokens with no user claims and `client_id` present; refuse tokens whose `aud` is not the SiPSi resource.
- `resolveScope` returns `service:<client_id>` for these callers. Phone sessions and device tokens are unchanged, and the two paths cannot mix (a bearer header never falls back to a phone session).
- Per-route scope check: `jobs POST` needs `print:submit` (or `print:generate` for generated content), reads need the matching scope. A missing scope is 403 with no detail beyond "scope".
- The service API only creates jobs for leaflets flagged `serviceAllowed` (admin toggle, default off) — so a stolen token still cannot print arbitrary catalogue items. See question 3.
- Config: `SIPSI_TUNNUS_ISSUER` (already exists) and a new `SIPSI_SERVICE_RESOURCE` (the audience). No client secrets live in SiPSi; they live with each caller.

### 3.5 Quotas

`quota.js` already keys on a scope string, so the change is small:

- New scope type `service:<client_id>`, with its own default (proposal: 30 sheets per hour per service client; admin-editable per client in the admin UI, stored in a `service_limits` table keyed by client id, default row for unknown clients).
- Global cap (60 per hour) still applies to everything; it is shared with phones. To keep a runaway service from starving people, add a **reserved share for phones**: services together may use at most e.g. 2/3 of the global cap (40 per hour). Both numbers admin-editable.
- Also a per-job cap (copies at most 10, already enforced) and a per-service daily cap (proposal 100 sheets) because a loop that prints every hour all night is the realistic failure, not a burst.
- Quota refusals answer 429 with `limit`, `used` and `Retry-After`, so callers back off instead of retrying.
- Idempotency: `POST /jobs` accepts an `Idempotency-Key` header (stored with the job for 24 h per service). A retry after a timeout returns the original job instead of printing twice. This matters more than any quota for the Pi and pitimer callers, which retry.

### 3.6 Audit

New `audit_log` table (also needed by the voucher work in task 10, so one table, not two): time, actor type (`phone`, `device`, `service`, `voucher`, `admin`), actor id (client id, device id, never a person's name), action (`job.create`, `job.refused.quota`, `job.refused.scope`, `token.rejected`), job id, leaflet id, sheets, a short reason, and the token `jti` when present. `print_jobs` gains `actor` (the same actor string) so the admin job log can show "sissi printed X". Retention 90 days by default, a config value; no personal data is involved because callers are services. Rejected tokens are logged with the reason but are rate-limited in the log (one line per client per minute) so a bad client cannot fill the table.

Admin screen additions: a "Services" panel (read-only list of clients that have printed, last job, sheets this hour and today, refusals), the per-client limits, a per-leaflet `serviceAllowed` switch, and a kill switch "Pause all service printing" (env `SIPSI_SERVICE_PRINTING=off` as the hard version).

### 3.7 Client side

- A small `@sipsi/client` (or a `sipsi print` mode in the CLI, task 11) that wraps discovery, the token source and `POST /jobs` with `Idempotency-Key`. Zero dependencies, ESM, in this repo.
- Sissi: the `sissi-view` component (task 8) is for people. A Sissi **server-side** automation (print this sheet when slide X shows) is a different path and would use a service client; it waits until Juha decides whether Sissi should print by itself at all.
- Pi side: piprogram or pitimer read the secret from the Pi env (not in the repo, same as other secrets). No IPs or hostnames in any repo.

### 3.8 Per-printer scopes (Juha 2026-11-30)

SiPSi today has one printer, reached through one agent device token. To allow several (church hall, office, a second site), a printer becomes a first-class row (`printers`: id, name, agent device token, enabled) and a job names its printer (`printerId`, default the single or default printer).

- **Scope format:** `<action>:<printer>`, for example `print:submit:hall`, `print:read:office`. `print:submit:*` means every printer. Printer ids are short lowercase slugs (`[a-z0-9-]`, max 32). The plain `print:submit` of 3.2 is shorthand for `print:submit:*`.
- **Why not one resource per printer:** a token has one audience, so one client would need one token per printer. Scopes keep one token and one discovery entry; the printer list is read from the SiPSi API (`print:read`) or the entry's `metadata.printers`.
- **Check:** `POST /jobs` requires `print:submit:<job's printer>` or `print:submit:*`. A job for another printer is 403.
- **Quotas, audit and leaflet allow-list** gain the printer: limits per service client and per printer, a global cap per printer (each printer has its own paper and toner), `audit_log.printer_id`, and `serviceAllowed` can be set per leaflet and printer (for example the A5 leaflet only on the hall printer).
- **Discovery:** one `print` entry for the SiPSi server; per-printer state (ok, paper out, offline) in `metadata.printers[]`.
- **Tunnus dependency:** the scope check in Tunnus must accept the pattern `print:<action>:<printer-slug>` and `*`, not a fixed list. This is what answer 1 (configurable scopes) needs: the deploy config declares scope patterns, and the client record lists concrete scopes. Needs a Tunnus change beyond the `print:*` PR: pattern-based service scopes, validated on client create, put, patch and `CLIENTS_FILE`.
- **Agents:** unchanged apart from one device token per printer (an agent serves one printer).

## 4. Security notes

- Tokens carry no user claims, so a service can never act as a person. A person's token can never carry `print:*` (Tunnus strips service scopes from user tokens).
- A leaked client secret is contained by: the audience (SiPSi only), scopes (submit only), the leaflet allow-list, per-client and global quotas, and one-client revoke in Tunnus.
- Because there is no token revocation list, the 10 minute lifetime is the worst case after a revoke. Optional: SiPSi keeps a short deny list of client ids set from the admin UI, which takes effect immediately.
- Physical safety first: a service job still goes through the same agent and printer lockdown. A paper or toner problem must hold new service jobs (queue limit, e.g. 20 queued per service) instead of piling up.
- Real hostnames, client ids and secrets belong in private deploy config, not in this public repo.

## 5. Order of work

1. Tunnus: configurable service scope patterns (including `print:<action>:<printer>` and `*`) and the `print` service type (PR in `jsilvanus/tunnus`).
2. SiPSi: audit table and actor column (shared with vouchers).
3. SiPSi: bearer verification via `createTokenVerifier`, `service:<id>` scope, scope checks, `serviceAllowed`, `Idempotency-Key`.
4. SiPSi: service quotas (per client, daily, reserved phone share) and 429 `Retry-After`.
5. SiPSi: discovery self-registration and heartbeat with state.
6. Admin UI: Services panel, limits, kill switch.
7. `@sipsi/client` and CLI mode; first caller (pitimer or Sissi automation) after Juha picks one.
8. Deploy handoff doc (client records, resource URI, secrets) for the deploy project. Nothing is deployed from here.

Tests as in the Tunnus PR: fake issuer with real RS256 keys, refused audience, expired, wrong scope, user-token-with-`client_id` refused, quota arithmetic for mixed phone and service load, idempotent retry, audit rows.

## 6. Decisions and open questions

Decided by Juha 2026-11-30: (1) scope list is configurable; (3) services limited to leaflets flagged `serviceAllowed`; (4) limits 30/hour, 100/day per service, services together at most 40 of the 60 global hourly cap; (5) colour by default, configurable; (6) audit retention 90 days; (7) the 10 minute token lifetime is enough, no deny list. Per-printer scopes: wanted, see 3.8.

Open:
- (2) Which caller goes first: unclear. Suggestion: pitimer or a script.
- Are the per-service limits per printer or across all printers? Suggestion: per service across printers, plus a global cap per printer.
- Is a second printer actually planned, or is this future-proofing? If future only, build the scope format now and the `printers` table with the second printer.
