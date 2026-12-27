# SiPSi (Simple Print Service)

SiPSi (Simple Print Service) is a print service for parish kiosks, phones, and parish services. Leaflets,
church-year sheets, event lists, and voucher-gated PDFs are queued on the server and printed on a local
IPP/IPPS printer through a small outbound-only agent running next to the printer.

## Packages

This is a pnpm workspace (`packages/*`):

- **`packages/server` (`@simple-print/server`)** — Fastify HTTP and WebSocket server (`/api/v1`, `/admin`, `/p/<token>`, `/api/v1/health`, `/api/v1/openapi.json`). Manages the leaflet library, print job queue and quotas, phone/kiosk UI, Tunnus OIDC admin sign-in, Tunnus service tokens and discovery registration, print vouchers (and optional voucher PDF upload), scheduled generators (`church-year`, `event-list`), and PostgreSQL/PGlite migrations.
- **`packages/agent` (`@simple-print/agent`)** — Outbound-only WebSocket print agent connecting to `/api/v1/agent/socket`. Fetches signed PDF links, prints via IPP Everywhere (`Print-Job`), polls `Get-Job-Attributes`, and reports printer supplies.
- **`packages/cli` (`@simple-print/cli`)** — `sipsi` command line client for leaflets, print jobs, supplies, devices, vouchers, limits, sticker URLs, and generators. See [packages/cli/README.md](packages/cli/README.md).
- **`packages/core` (`@simple-print/core`)** — Shared helpers used across packages.

## Requirements

- Node.js 24 (`>=24`, see `.nvmrc`)
- pnpm 11 (`corepack enable`, pinned to `pnpm@11.23.0` in `package.json`)
- `poppler-utils` (`pdfinfo`, `pdftoppm`) on the server host when `WORK_BACKEND=local` (the default); not needed with `WORK_BACKEND=fleet` (`fffleet`)
- PostgreSQL in production (`DATABASE_URL`); local development and tests fall back to embedded PGlite under `SIPSI_DATA_DIR/pgdata`

## Development

```sh
pnpm install
pnpm test
```

Other workspace scripts: `pnpm lint`, `pnpm build`.

Run the server or agent locally:

```sh
pnpm --filter @simple-print/server start   # listens on SIPSI_HOST:SIPSI_PORT (default 127.0.0.1:3000)
pnpm --filter @simple-print/agent start    # requires SIPSI_PRINTER_URL, SIPSI_SERVER_URL, SIPSI_DEVICE_TOKEN
```

## Container image and CI

The server container image is defined at [packages/server/Dockerfile](packages/server/Dockerfile) and built from the repository root:

```sh
docker build -f packages/server/Dockerfile -t ghcr.io/jsilvanus/sipsi .
# Lean image without poppler-utils (requires WORK_BACKEND=fleet):
docker build -f packages/server/Dockerfile --build-arg LOCAL_PROCESSING=false -t ghcr.io/jsilvanus/sipsi:lean .
```

The container exposes port `3000`, declares `VOLUME ["/data"]`, and defaults to `NODE_ENV=production`, `SIPSI_DATA_DIR=/data`, `SIPSI_HOST=0.0.0.0`, and `SIPSI_PORT=3000`.

GitHub Actions workflows:

- [.github/workflows/ci.yml](.github/workflows/ci.yml) — runs `pnpm install --frozen-lockfile` and `pnpm test` on Node 24 for pushes to `main` and `claude/**`, and on pull requests.
- [.github/workflows/publish.yml](.github/workflows/publish.yml) — builds `packages/server/Dockerfile` and pushes `ghcr.io/jsilvanus/sipsi` on pushes to `main`, `v*` tags, or manual `workflow_dispatch`.

## Command line: `sipsi`

`packages/cli` (`@simple-print/cli`) is the `sipsi` command line client against a running server. It needs `SIPSI_URL` and, for the admin commands, `SIPSI_COOKIE` (leaflet commands take `SIPSI_TOKEN`). See [packages/cli/README.md](packages/cli/README.md).

```sh
node packages/cli/src/bin.js --help
```

## Documentation

- [docs/DATABASE.md](docs/DATABASE.md) — PostgreSQL, PGlite, migrations, and full environment variable reference
- [docs/ADMIN.md](docs/ADMIN.md) — Tunnus OIDC admin sign-in, leaflets, job log, and supplies
- [docs/PHONE.md](docs/PHONE.md) — QR sticker URL, phone sessions, quotas, kiosk mode, and Sissi deep links
- [docs/VOUCHERS.md](docs/VOUCHERS.md) — print vouchers and voucher-gated PDF upload
- [docs/GENERATORS.md](docs/GENERATORS.md) — `church-year` and `event-list` (SiEvE) leaflet generators
- [docs/SERVICES.md](docs/SERVICES.md) — Tunnus `client_credentials` service callers, scopes, quotas, and audit log
- [docs/AGENT.md](docs/AGENT.md) — print agent setup, systemd unit, and WebSocket/IPP protocol
- [docs/LOCKDOWN.md](docs/LOCKDOWN.md) — printer, agent host, and optional tablet kiosk lockdown checklist
- [docs/plan.md](docs/plan.md) & [docs/service-tokens-plan.md](docs/service-tokens-plan.md) — build and service-token design plans

## Licence

EUPL-1.2. See [LICENSE](LICENSE).

## Configuration

No hostnames, IP addresses or credentials are kept in this repository. Deployment values are supplied through environment variables (`SIPSI_*`, `DATABASE_URL`, `WORK_BACKEND`, `FFFLEET_*` on the server; `SIPSI_PRINTER_URL`, `SIPSI_SERVER_URL`, `SIPSI_DEVICE_TOKEN` on the agent). See [docs/DATABASE.md](docs/DATABASE.md) for the complete list.
