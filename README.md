# SiPSi (Simple Print Service)

SiPSi (Simple Print Service) is a print service for parish kiosks. Leaflets, church-year sheets and event lists are
printed on a local IPP printer through a small agent that runs next to the printer.

Status: task 1 (repository skeleton). The plan is in [docs/plan.md](docs/plan.md).

## Requirements

- Node.js 24 (see `.nvmrc`)
- pnpm 11 (`corepack enable`)

## Development

```sh
pnpm install
pnpm test
```

## Licence

EUPL-1.2. See [LICENSE](LICENSE).

## Configuration

No hostnames, IP addresses or credentials are kept in this repository. Deployment
values are supplied through environment variables (for example `SPS_PRINTER_URL`).
