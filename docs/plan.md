# SiPSi (Simple Print Service): build plan

Brand: SiPSi. Image `ghcr.io/jsilvanus/sipsi`, env prefix `SIPSI_`, CLI `sipsi`.
Licence: EUPL-1.2.

The plan artifact in the Media projects project is the source of truth for decisions.
This file tracks the order of work.

## Packages

| Package | Role |
|---|---|
| server | Fastify, `/api/v1`, OpenAPI, SQLite (dev) / Postgres (prod), disk or S3 storage, Chromium HTML to PDF generators |
| kiosk | React + Vite: carousel, gallery, print dialog, printer state, 60 s idle reset, optional rotating QR code (off by default) |
| phone | Web UI opened from the static sticker QR code; reuses the kiosk endpoints under a phone token (see "Phone printing") |
| admin | React, Tunnus OIDC: uploads, ordering, job log, supplies, device tokens, vouchers, sticker URL rotation |
| agent | Outbound WebSocket to the server with a device token; IPP Print-Job, Get-Job-Attributes, Get-Printer-Attributes, supply reporting |
| sissi-view | React component: tap a slide with a printId to open the print dialog |
| cli | `sipsi` command |

## Task order (one PR each)

1. Repo skeleton, CI, this plan. (Done: PR #1.)
2. server: schema, OpenAPI, leaflet CRUD, PDF upload, storage adapter.
3. server: print-job queue, quotas (per kiosk, per phone, global hourly cap), agent WebSocket protocol, signed PDF links, phone token and sticker URL.
4. agent: IPP client, reconnect, supplies; fake IPP server tests; `docs/AGENT.md` (kirkonpi and Pi Zero 2 W).
5. admin UI.
6. kiosk UI.
7. phone UI: the sticker landing page, phone token, quotas (reuses kiosk endpoints).
8. sissi-view component (needs a small change in simple-smart-signage; ask first).
9. generators: renderer, church-year sheet, event list connector (Katrina preset, placeholder URL).
10. vouchers: issue, PIN entry on phone and kiosk, PDF unlock, audit log (after kiosk and phone work).
11. cli, Dockerfile, `docs/DEPLOYMENT.md` (handoff only; no VPS deploy from this project).
12. canva-pieco-app "Tulostettavat" export target (separate repo and thread).

## Fixed decisions

- Printer: HP Color LaserJet Pro 4202dn. IPP Everywhere, PDF sent directly. No folding.
- Agent is host-agnostic: kirkonpi or Pi Zero 2 W. Printer URL from `SIPSI_PRINTER_URL`
  (`ipp://` or `ipps://` only; the agent refuses to start otherwise). No IPs in the repo.
- Anyone on the premises may print at the kiosk. Default quota 20 sheets per hour per kiosk, admin-adjustable.
- Kiosk token scope: list leaflets and create print jobs within quota. No upload, no arbitrary PDF.
- Mass order generator is phase 2.
- Lockdown checklist: `docs/LOCKDOWN.md` (written with task 11).

## Phone printing (Option A)

Chosen over direct AirPrint/Mopria (no quota, no audit, reopens protocols) and vendor cloud print (data leaves the premises). Discovery: `/mnt/project-files/print/qr-personal-device-discovery-2026-11-29.md`.

- **Primary entry point: a static QR sticker** on the kiosk (and posters) that opens the phone UI on the person's own phone. The sticker URL is fixed, so it can be printed once.
- The sticker URL is rotatable by an admin. Rotating it invalidates the old sticker URL, for example when it leaks.
- **Optional rotating on-screen code:** the kiosk can also show a QR code that rotates every 10 minutes. Off by default; enabled by a setting.
- The phone UI reuses the kiosk endpoints (list leaflets, create print job) under a short-lived phone-session token issued when the sticker page is opened.
- Abuse limits, in layers:
  - Per-phone quota: 10 sheets per hour by default, configurable in the admin UI.
  - Global hourly cap across all phones, configurable in the admin UI.
  - Rate limits on the public URL.
- "Save PDF to phone" option: the phone downloads the PDF of a leaflet or sheet it selected, within the same quota rules.
- PDF upload from phones is not part of the phone UI. PDF uploads go only through deacon vouchers (see below). The config flag `SIPSI_PHONE_PDF_UPLOAD` (off) is kept for the voucher path only.
- The agent prints as for kiosk jobs; phones never talk to the printer.

## Print vouchers (free-form printing)

For people who need to print outside the kiosk catalogue (for example low-income members, or other approved uses). Issued by deacons.

- A deacon (Tunnus role) issues a voucher in the admin UI: a short code plus PIN, a sheet quota, an expiry (one-time or time-limited).
- The holder enters code and PIN on the phone UI or the kiosk. A valid voucher unlocks PDF upload and any printing within its quota.
- Store no personal data beyond an optional free-text purpose (GDPR). No names, no member ids.
- The PIN is stored hashed. Vouchers can be revoked.
- Every issue, use and revoke goes to an audit log (time, voucher id, device, sheets, job id).
- Build after the kiosk and phone work (task 10).

## Open

- Katrina-tunneli endpoint (placeholder preset until Juha provides it).
- Voucher policy details (default quota, default expiry) for the deacons; defaults in code are configurable.
- Global hourly cap default (value to be chosen; configurable).
