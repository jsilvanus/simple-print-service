# SiPSi (simple-print-service): build brief for Haiku threads (2026-11-29)

Plan doc (source of truth): https://claude.ai/artifact/FrmPSktHEeUMBf6Nvgv6u8

## Settled decisions (Juha, 2026-11-29)
- Repo: jsilvanus/simple-print-service, public, EUPL-1.2. Created with gh on Bonum (D:\pieco-apps).
- Print agent must be host-agnostic: runs on kirkonpi (user systemd) OR a Pi Zero 2 W. Document both setups in docs/AGENT.md. No IPs/hostnames in the repo; printer URL via env (SPS_PRINTER_URL=ipp://...).
- Event data source: "Katrina-tunneli" (name only so far). Build a generic varfetch-style connector (URL, auth, JSONPath mapping); ship a Katrina preset with placeholder URL; ask Juha for the endpoint when wiring it.
- Kiosk: anyone may print (kiosk is on parish premises), default 20 sheets/hour per kiosk, colour allowed, admin-adjustable.
- Printer: HP Color LaserJet Pro 4202dn (not dne). IPP Everywhere, PDF direct. No folding.
- Mass order generator = phase 2 (text licensing open). Not now.

## House style
Node 24, ESM, pnpm workspace, node:test (or vitest for React), OpenAPI spec for server, CLI. No secrets/IPs/logins in repo. Real printer never used in tests: fake IPP server.

## Packages
server (Fastify, /api/v1, OpenAPI, SQLite dev / Postgres prod, disk or S3 storage, Chromium HTML->PDF generators), kiosk (React/Vite, carousel, gallery, print dialog, printer state, idle reset 60 s), admin (React, Tunnus OIDC), agent (outbound WebSocket to server with device token, IPP Print-Job / Get-Job-Attributes / Get-Printer-Attributes, supply reporting), sissi-view (React component, tap slide with printId -> print dialog), cli (sps).

## Task order (one PR each)
1. Repo skeleton + CI + docs/plan.md (Bonum, gh repo create).
2. server: schema, OpenAPI, leaflet CRUD + PDF upload, storage adapter.
3. server: print-job queue, quotas, agent WebSocket protocol, signed PDF links.
4. agent: IPP client + reconnect + supplies; fake IPP server tests; docs/AGENT.md (kirkonpi and Pi Zero 2 W).
5. admin UI (Tunnus OIDC, uploads, ordering, job log, supplies, device tokens).
6. kiosk UI.
7. sissi-view component (+ small simple-smart-signage change exposing printId on slides: ask Juha first, other repo).
8. generators: renderer, church-year sheet (anno-api), event list connector (Katrina preset).
9. cli + Dockerfile + docs/DEPLOYMENT.md (handoff to "Seurakunnan appit"; never deploy VPS from this project).
10. canva-pieco-app "Tulostettavat" export target (separate repo, separate thread).
