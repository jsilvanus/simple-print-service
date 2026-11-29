# SiPSi (Simple Print Service): build plan

Brand: SiPSi. Image `ghcr.io/jsilvanus/sipsi`, env prefix `SIPSI_`, CLI `sipsi`.
Licence: EUPL-1.2.

The plan artifact in the Media projects project is the source of truth for decisions.
This file tracks the order of work.

## Packages

| Package | Role |
|---|---|
| server | Fastify, `/api/v1`, OpenAPI, SQLite (dev) / Postgres (prod), disk or S3 storage, Chromium HTML to PDF generators |
| kiosk | React + Vite: carousel, gallery, print dialog, printer state, 60 s idle reset |
| admin | React, Tunnus OIDC: uploads, ordering, job log, supplies, device tokens |
| agent | Outbound WebSocket to the server with a device token; IPP Print-Job, Get-Job-Attributes, Get-Printer-Attributes, supply reporting |
| sissi-view | React component: tap a slide with a printId to open the print dialog |
| cli | `sipsi` command |

## Task order (one PR each)

1. Repo skeleton, CI, this plan.
2. server: schema, OpenAPI, leaflet CRUD, PDF upload, storage adapter.
3. server: print-job queue, quotas, agent WebSocket protocol, signed PDF links.
4. agent: IPP client, reconnect, supplies; fake IPP server tests; `docs/AGENT.md` (kirkonpi and Pi Zero 2 W).
5. admin UI.
6. kiosk UI.
7. sissi-view component (needs a small change in simple-smart-signage; ask first).
8. generators: renderer, church-year sheet, event list connector (Katrina preset, placeholder URL).
9. cli, Dockerfile, `docs/DEPLOYMENT.md` (handoff only; no VPS deploy from this project).
10. canva-pieco-app "Tulostettavat" export target (separate repo and thread).

## Fixed decisions

- Printer: HP Color LaserJet Pro 4202dn. IPP Everywhere, PDF sent directly. No folding.
- Agent is host-agnostic: kirkonpi or Pi Zero 2 W. Printer URL from `SIPSI_PRINTER_URL`
  (`ipp://` or `ipps://` only; the agent refuses to start otherwise). No IPs in the repo.
- Anyone on the premises may print at the kiosk. Default quota 20 sheets per hour per kiosk, admin-adjustable.
- Kiosk token scope: list leaflets and create print jobs within quota. No upload, no arbitrary PDF.
- Mass order generator is phase 2.
- Lockdown checklist: `docs/LOCKDOWN.md` (written with task 9).
- Phone UI (QR and personal device) reuses the kiosk endpoints; design pending Juha's choice.

## Open

- Katrina-tunneli endpoint (placeholder preset until Juha provides it).
- QR and personal-device printing: discovery pending.
