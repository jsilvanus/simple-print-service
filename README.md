# SiPSi (Simple Print Service)

SiPSi (Simple Print Service) is a print service for parish kiosks. Leaflets, church-year sheets and event lists are
printed on a local IPP printer through a small agent that runs next to the printer.

Status: task 1 (repository skeleton), with the `sipsi` command line client. The plan is in [docs/plan.md](docs/plan.md).

## Requirements

- Node.js 24 (see `.nvmrc`)
- pnpm 11 (`corepack enable`)

## Development

```sh
pnpm install
pnpm test
```

## Command line: `sipsi`

`packages/cli` (`@simple-print/cli`) is the `sipsi` command line client: leaflets, print jobs, supplies, devices,
vouchers, limits, the sticker and generators, against a running server. It needs `SIPSI_URL` and, for the admin
commands, `SIPSI_COOKIE` (leaflet commands take `SIPSI_TOKEN`). See [packages/cli/README.md](packages/cli/README.md).

```sh
node packages/cli/src/bin.js --help
```

## Licence

EUPL-1.2. See [LICENSE](LICENSE).

## Configuration

No hostnames, IP addresses or credentials are kept in this repository. Deployment
values are supplied through environment variables (for example `SPS_PRINTER_URL`).
