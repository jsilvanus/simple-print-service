# SiPSi (Simple Print Service): build plan

Brand: SiPSi. Image `ghcr.io/jsilvanus/sipsi`, env prefix `SIPSI_`, CLI `sipsi`.
Licence: EUPL-1.2.

The plan artifact in the Media projects project is the source of truth for decisions.
This file tracks the order of work.

## Deployment model

- **Primary:** a static QR sticker on the parish premises opens the phone-first UI at a fixed sticker URL on the server. No tablet is needed.
- **Optional extra:** a tablet in kiosk mode can open the same UI at the same URL. No separate kiosk app is built, and there is no rotating on-screen QR code.

## Packages

| Package | Role |
|---|---|
| server | Fastify, `/api/v1`, OpenAPI, PostgreSQL (PGlite in dev and tests); see DATABASE.md, disk or S3 storage, Chromium HTML to PDF generators |
| web | Phone-first UI served at the sticker URL: leaflet carousel and gallery, print dialog, quotas, voucher entry, "Save PDF to phone". Tablet kiosk mode uses the same UI (optional, see below) |
| admin | React, Tunnus OIDC: uploads, ordering, job log, supplies, device tokens, vouchers, quotas, sticker URL rotation |
| agent | Outbound WebSocket to the server with a device token; IPP Print-Job, Get-Job-Attributes, Get-Printer-Attributes, supply reporting |
| sissi-view | React component: tap a slide with a printId to open the print dialog |
| cli | `sipsi` command |

## Task order (one PR each)

1. Repo skeleton, CI, this plan. (Done: PR #1.)
2. server: schema, OpenAPI, leaflet CRUD, PDF upload, storage adapter.
3. server: print-job queue, quotas (per phone, per device, global hourly cap), agent WebSocket protocol, signed PDF links, sticker URL and phone sessions.
4. agent: IPP client, reconnect, supplies; fake IPP server tests; `docs/AGENT.md` (kirkonpi and Pi Zero 2 W).
5. admin UI.
6. web: phone-first UI at the sticker URL (carousel, gallery, print dialog, quotas, "Save PDF to phone", high contrast and big text toggles, WCAG 2.2 AA).
7. web: optional tablet kiosk mode on the same UI (idle reset 60 s, no sign-in needed).
8. sissi-view component (needs a small change in simple-smart-signage; ask first).
9. generators: renderer, church-year sheet, event list connector (SiEvE (simple-event-funnel) preset, placeholder URL).
10. vouchers: issue, PIN entry on the phone UI and the tablet, PDF unlock, audit log (after the web work).
11. cli, Dockerfile, `docs/DEPLOYMENT.md` (handoff only; no VPS deploy from this project).
12. canva-pieco-app export target "Esitteiden itsetulostus (Sipsi)" (separate repo and thread; waits for Juha's go).

## Fixed decisions

- Printer: **open**. HP Color LaserJet Pro 4202dn or Canon LBP673Cdw II, decided on toner price and supply. The code stays printer-agnostic: IPP Everywhere, PDF sent directly, no folding. Nothing in the code may depend on one model.
- Agent is host-agnostic: kirkonpi or Pi Zero 2 W. Printer URL from `SIPSI_PRINTER_URL`
  (`ipp://` or `ipps://` only; the agent refuses to start otherwise). No IPs in the repo.
- Anyone on the premises may print. Default quota 20 sheets per hour per device (tablet or phone), admin-adjustable. (Phone default is 10 sheets per hour; see below.)
- Default scope for the phone UI and tablet: list leaflets and create print jobs within quota. No upload, no arbitrary PDF.
- Mass order generator is phase 2.
- Lockdown checklist: `docs/LOCKDOWN.md` (written with task 11). Printer and agent lockdown are required; tablet lockdown is optional (see below).

## Phone printing (primary)

Chosen over direct AirPrint/Mopria (no quota, no audit, reopens protocols) and vendor cloud print (data leaves the premises). Discovery: `/mnt/project-files/print/qr-personal-device-discovery-2026-11-29.md`.

- **Entry point: a static QR sticker** on the premises and on posters. It opens the phone-first UI at the sticker URL, which is fixed, so it can be printed once.
- The sticker URL is rotatable by an admin. Rotating it invalidates the old sticker URL, for example when it leaks.
- The UI issues a short-lived phone session when the page is opened. Every print job uses that session.
- Abuse limits, in layers:
  - Per-phone quota: 10 sheets per hour by default, configurable in the admin UI.
  - Global hourly cap across all phones and devices, 60 sheets per hour by default, configurable in the admin UI.
  - Rate limits on the public URL.
- "Save PDF to phone": the phone downloads the PDF of a leaflet or sheet it selected, within the same quota rules.
- PDF upload from phones is not part of the phone UI. PDF uploads go only through deacon vouchers (see below). The config flag `SIPSI_PHONE_PDF_UPLOAD` (off) is kept for the voucher path only.
- The agent prints as for every job; phones never talk to the printer.

### Phone UI layout and accessibility (Juha 2026-11-30)

- **Landing view:** a leaflet carousel in the middle. Accessibility toggles across the top. A button at the bottom opens the gallery of leaflets and sheets.
- **Accessibility toggles:** high contrast mode and big text mode. Both are toggled from the landing view and remembered per device (local storage, with a fallback when storage is blocked).
- **Carousel:** keyboard usable, with previous and next controls. Auto-advance is off by default and must be pausable.
- **Standard:** WCAG 2.2 AA. Use semantic markup, ARIA only where needed, visible focus, and no motion-only cues.
- **Print dialog:** the same component is used by the phone UI and by the Sissi entry (task 8). Keep it consistent with the Sissi accessibility work, which another thread audits.

## Tablet kiosk mode (optional)

- An optional tablet can run the same UI in kiosk mode at the same URL: 60 s idle reset, no sign-in, and the default device quota of 20 sheets per hour.
- No separate kiosk app is built. There is no rotating on-screen QR code.
- The tablet lockdown is an optional section of the lockdown docs, used only when a tablet is deployed. Its checklist: device-owner kiosk (lock task, USB file transfer and debugging disabled, safe boot and factory reset disallowed, status bar and settings blocked, kiosk URL only).

## Print vouchers (free-form printing)

For people who need to print outside the catalogue (for example low-income members, or other approved uses). Issued by deacons.

- A deacon (Tunnus role) issues a voucher in the admin UI: a short code plus PIN, a sheet quota, an expiry (one-time or time-limited).
- The holder enters code and PIN in the phone UI (or on a tablet). A valid voucher unlocks PDF upload and any printing within its quota.
- Store no personal data beyond an optional free-text purpose (GDPR). No names, no member ids.
- The PIN is stored hashed. Vouchers can be revoked.
- Every issue, use and revoke goes to an audit log (time, voucher id, device, sheets, job id).
- Build after the web work (task 10).

## Sissi and Canva (Juha 2026-11-29)

- Sissi is a display and entry point, not the SiPSi UI. The phone-first UI is served by the SiPSi server at the sticker URL. A Sissi slide with a printId opens the print dialog (the `sissi-view` component, task 8, which needs a small change in simple-smart-signage; waits for Juha's go).
- Canva export target name: "Esitteiden itsetulostus (Sipsi)", following the "Target (app)" convention. Task 12, in the canva-pieco-app repo; waits for Juha's go.

## Open

- Printer model: Canon i-SENSYS LBP673Cdw II is the leading choice (A5 duplex in its manual; lower running cost; not yet ordered). HP 4202dn remains an option. Code stays IPP-generic; test fixtures must not assume a vendor.
- SiEvE (simple-event-funnel) endpoint for the event list (set in the admin page).
- Voucher defaults: 50 sheets, expiring after 30 days (admin-editable, per voucher).
- Global hourly cap: default 60 sheets per hour across all phones and devices (admin-editable).
