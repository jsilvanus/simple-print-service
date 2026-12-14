# Database

SiPSi keeps its metadata (leaflets, print jobs, device tokens, print vouchers and their audit log)
in PostgreSQL. PDFs and thumbnails are files in `SIPSI_DATA_DIR/media` and do not go in the database.
The `settings` table (key and value, both text) holds the sticker token and the admin-adjustable hourly
limits; see [PHONE.md](PHONE.md).

## Production: DATABASE_URL

Set `DATABASE_URL` to a PostgreSQL connection string, for example
`postgres://<user>:<password>@<host>:5432/<database>`. The app uses one database owned by its own role
(the shared-Postgres pattern of the other riksunsrk apps). Keep the URL in the host's env file or secret
store, never in the repository.

## Start-up migrations

The app creates and updates its schema itself. Every start-up runs the pending migrations from
`packages/server/src/migrations.js` before the server listens:

- A `schema_migrations` table records each applied version with its time.
- All pending migrations run in one transaction, and the run holds a transaction-scoped advisory lock
  (`pg_advisory_xact_lock`). Two replicas that start together apply each migration once; the second
  one waits and then finds nothing to do.
- If any statement fails, the whole run is rolled back and the app does not start.
- Running the migrations again is harmless: a second start-up applies nothing.

No separate migration command is needed.

## Development and tests: PGlite

When `DATABASE_URL` is not set, the app uses PGlite, an embedded PostgreSQL in the same process. It
stores its data in `SIPSI_DATA_DIR/pgdata` (default `./data/pgdata`) and logs a warning that this is not
for production. It speaks the same SQL as the server, so the code does not change between the two.

Tests also use PGlite, in memory, so CI needs no database service. `node --test` in
`packages/server` runs everything.

To run the tests against a real PostgreSQL as well, point `TEST_DATABASE_URL` at a scratch database.
The database gets the migrations applied, so do not use one that holds real data. Without the variable,
the opt-in test is skipped.

## Column conventions

- Timestamps are `TEXT` holding ISO 8601 strings without a trailing `Z`, as the API has always returned
  them. Keep this form for new columns so that the API output does not change.
- Booleans are `INTEGER` with 0 or 1.
- `int8` and `numeric` results are returned to JavaScript as numbers (the driver is set up that way in
  `src/db.js`). Do not rely on BigInt or strings.

## Adding a migration

1. Append a new entry to `MIGRATIONS` in `packages/server/src/migrations.js` with the next version
   number (the previous version plus one). Never change or reorder an entry that has been applied
   anywhere.
2. Put each SQL statement in its own string in `statements`; do not put several statements in one
   string.
3. Write the statements so that they make sense on a database that already has the earlier versions,
   and keep existing rows valid (give new `NOT NULL` columns a default).
4. Add or extend a test in `packages/server/test/db.test.js` when the change is more than a new table.
5. Run `node --test` in `packages/server` and check that the new version appears in
   `schema_migrations`.

## Transactions

Operations that must not interleave (creating a print job with its quota check and voucher spend,
creating and reordering leaflets, which assign display positions) run in `db.tx(...)` under an advisory lock. Conditional `UPDATE ... RETURNING`
statements and `FOR UPDATE` locks keep the voucher count from going above its total.

## Environment variables

The server reads these from the environment. Nothing is defaulted to a secret or to an address
in the repository.

| Variable | Needed | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | production | PostgreSQL connection string. Absent: PGlite under `SIPSI_DATA_DIR/pgdata`. |
| `SIPSI_DATA_DIR` | recommended | Media files, and the PGlite data when `DATABASE_URL` is absent. Default `./data`. |
| `SIPSI_PORT` | no | HTTP port, default 3000. |
| `SIPSI_HOST` | no | Listen address, default 127.0.0.1 (the container image sets 0.0.0.0). |
| `SIPSI_PUBLIC_URL` | with Tunnus or fleet | Public base URL of this server, used in links and discovery. |
| `SIPSI_TUNNUS_ISSUER` | admin sign-in | Tunnus OIDC issuer URL. Without it every admin route answers 403. |
| `SIPSI_TUNNUS_CLIENT_ID` | admin sign-in | Tunnus client id. |
| `SIPSI_TUNNUS_CLIENT_SECRET` | admin sign-in | Tunnus client secret. Secret. |
| `SIPSI_ADMIN_GROUP` | admin sign-in | Tunnus group whose members are admins. |
| `SIPSI_PUBLISH_GROUPS` | leaflet routes (bearer) | Optional comma list of extra Tunnus groups (for example the Canva write group) that may create, edit and upload leaflets with a bearer token, like the admin group. No other admin rights. |
| `SIPSI_SESSION_SECRET` | admin sign-in, phone printing | Signs the admin and phone session cookies, at least 32 characters. Without it phones cannot print. Secret. |
| `SIPSI_RATE_LIMIT_PER_MINUTE` | no | Per-IP limit on the sticker page and job creation, default 60. |
| `SIPSI_TRUST_PROXY` | behind a proxy | `1` takes the client address from `X-Forwarded-For`. |
| `SIPSI_LINK_SECRET` | print jobs | Signs the PDF links the agents and fleet workers fetch. Without it no job can be sent. Secret. |
| `SIPSI_VOUCHER_SECRET` | vouchers | Signs voucher tokens. Without it the redeem route answers 404. Secret. |
| `SIPSI_PHONE_PDF_UPLOAD` | no | `on` lets a voucher holder upload a PDF (default off, the route answers 404). Needs `SIPSI_VOUCHER_SECRET`. |
| `SIPSI_MAX_VOUCHER_PDF_BYTES` | no | Largest voucher upload, default 10 MB. The multipart limit (`SIPSI_MAX_PDF_BYTES`) still applies above it. |
| `SIPSI_MAX_VOUCHER_PDF_PAGES` | no | Most pages in a voucher upload, default 20. |
| `SIPSI_MAX_PDF_BYTES` | no | Largest PDF accepted, default 20 MB. |
| `SIPSI_DISCOVERY_SERVICE_ID`, `SIPSI_DISCOVERY_SERVICE_NAME`, `SIPSI_DISCOVERY_VENUE`, `SIPSI_DISCOVERY_ORGANIZATION` | no | Service registration in Tunnus discovery (defaults `sipsi`, `Sipsi (<organization>)`, `parish-wide` and organization `Riihimäen seurakunta`). The export target is named `Sipsi - Esitteiden itsetulostus (<organization>)` with description `Esitteiden itsetulostus`. |
| `WORK_BACKEND` | no | `local` (default, needs poppler) or `fleet`. |
| `FFFLEET_URL`, `FFFLEET_CLIENT_ID`, `FFFLEET_CLIENT_SECRET` | `WORK_BACKEND=fleet` | The FFFleet worker service. The client secret is secret. |

Agent (`packages/agent`, see [AGENT.md](AGENT.md)):

| Variable | Needed | Purpose |
| --- | --- | --- |
| `SIPSI_PRINTER_URL` | yes | `ipp://host/path` or `ipps://host/path` of the printer. |
| `SIPSI_SERVER_URL` | yes | Server base URL, `https://` in production. |
| `SIPSI_DEVICE_TOKEN` | yes | Device token from the admin page, at least 16 characters. Secret. |
| `SIPSI_MAX_PDF_BYTES` | no | Largest PDF accepted, default 20 MB. |
| `SIPSI_AGENT_NAME` | no | Name shown in the admin page, default `sipsi-agent`. |
