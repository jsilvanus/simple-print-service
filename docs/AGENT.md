# SiPSi agent

The agent runs on a host on the parish network, next to the printer. It makes one
outbound WebSocket connection to the SiPSi server, prints the jobs the server sends
through IPP, and reports job status and supplies back. It never opens a listening port.

The agent is host-agnostic. It runs on kirkonpi (Raspberry Pi 4) or on a Raspberry Pi
Zero 2 W. Nothing in the code or the repository names a host, address or printer.
Those values come from the environment.

> Status: unverified against a real printer. Tests use a fake IPP server
> (`packages/agent/test/fake-ipp-server.js`). The first run against the real printer is
> part of commissioning and must be recorded in the deployment notes.

## What it does

- **Print**: fetches a PDF from the server (only from the server's own origin, no redirects,
  size capped, `%PDF-` checked) and sends it with IPP `Print-Job`.
- **Follow**: polls IPP `Get-Job-Attributes` until the job completes, is cancelled or aborts,
  and reports each step (`printing`, `done`, `failed`).
- **Supplies**: every five minutes, and when the server connects, it sends the printer state
  and toner or paper levels (IPP `Get-Printer-Attributes`). Unknown levels are sent as `null`.
- **Reconnect**: after a lost connection it retries with exponential backoff, from 1 s up to 60 s,
  with jitter. A job id already in progress is never printed twice.

## Configuration

All values come from the environment. The agent refuses to start (exit code 2) when a required
value is missing or unsafe.

| Variable | Required | Meaning |
|---|---|---|
| `SIPSI_PRINTER_URL` | yes | `ipp://host/path` or `ipps://host/path`. Any other scheme is refused. |
| `SIPSI_SERVER_URL` | yes | Server base URL, `https://` in production. |
| `SIPSI_DEVICE_TOKEN` | yes | Device token issued by the admin UI (at least 16 characters). Secret. |
| `SIPSI_MAX_PDF_BYTES` | no | Largest PDF accepted, default 20 MB. |
| `SIPSI_AGENT_NAME` | no | Name shown in the admin UI and sent as the requesting user, default `sipsi-agent`. |

The printer URL is never written into the repository. Put it in the host's env file, for example
`SIPSI_PRINTER_URL=ipp://<printer-address>/ipp/print`.

Keep the env file readable only by the service user (`chmod 600`). Never paste the device token
into logs, tickets or chat.

## Running on kirkonpi (user systemd)

```ini
# ~/.config/systemd/user/sipsi-agent.service
[Unit]
Description=SiPSi print agent
After=network-online.target

[Service]
WorkingDirectory=%h/apps/simple-print-service/packages/agent
EnvironmentFile=%h/.config/sipsi-agent.env
ExecStart=/usr/bin/env node src/index.js
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now sipsi-agent
loginctl enable-linger "$USER"        # keep it running without a login session
journalctl --user -u sipsi-agent -f
```

Deploy from the `main` branch only.

## Running on a Raspberry Pi Zero 2 W

The Zero 2 W has 512 MB of RAM and is enough for the agent alone, because it holds
one PDF at a time (at most `SIPSI_MAX_PDF_BYTES`). Use the same unit file and env file
as on kirkonpi.

- Check the Node 24 build for this OS before installing. A 32-bit (armv7) image may not have
  a Node 24 build. If it does not, use a 64-bit OS image.
- Use a Wi-Fi or Ethernet link that can reach the printer. The printer's IP allow list
  (see `docs/LOCKDOWN.md`) must allow this host only.
- Do not run other SiPSi packages on the Zero. Only the agent belongs there.

## Protocol (agent side)

The token goes in the first message, never in the URL, so it does not reach access logs.

```
agent -> server   { "type": "hello", "token": "...", "agent": "kirkonpi" }
server -> agent   { "type": "job", "jobId": 5, "pdfUrl": "/api/v1/signed/leaflets/<id>?exp=..&sig=..",
                    "copies": 2, "color": true, "duplex": false }
agent -> server   { "type": "job.status", "jobId": 5, "status": "printing", "printerJobId": 9 }
agent -> server   { "type": "job.status", "jobId": 5, "status": "done", "printerJobId": 9 }
agent -> server   { "type": "job.status", "jobId": 5, "status": "failed", "error": "..." }
agent -> server   { "type": "supplies", "printer": { "state": "idle", ... }, "markers": [ ... ] }
```

The server side is `GET /api/v1/agent/socket` (WebSocket, `packages/server/src/agent-hub.js`).
It sends a job only to a connected device that has no job in flight. A device may only report on
jobs sent to it. If a device disconnects before it reports `printing`, its job goes back to the
queue. A job that was already `printing` when the device dropped stays `PRINTING`; recovery for
that case is a later task. Unknown or revoked tokens are closed with code 4401.

Device tokens are created with `devices.create(name)` in the server (the admin UI, task 5, adds
the screen). Only the SHA-256 hash is stored.

## Printer

The code is printer-agnostic: it uses IPP Everywhere (PDF direct, no vendor driver). Vendor
details belong only in `docs/LOCKDOWN.md`. The agent sends `print-color-mode` and `sides` from
the job, and it reads `marker-*` attributes for supplies.

## Testing

```bash
pnpm --filter @simple-print/agent test
```

The tests never touch a real printer. `test/fake-ipp-server.js` answers the three IPP operations
on `127.0.0.1` with a random port, and only in tests.
