# Lockdown checklist

The printer may only receive print jobs from the SiPSi agent. Phones, guests and people at the printer
cannot print past the quota, and nobody can use the printer for anything else.
This checklist is the required part (printer and agent host). The tablet part is optional and applies only
when a tablet is deployed.

Placeholders are in angle brackets: `<agent-host-address>`, `<admin-password>`. Real values are kept in the
parish password store and the deployment notes, never in this repository.

## 1. Printer, generic (embedded web server)

Do these in the printer's embedded web server (EWS), over HTTPS, before the printer goes on the parish network.

1. **Admin password.** Set a new administrator password. Use a long, unique one. Do not keep the factory default.
2. **USB walk-up off.** Turn off printing from a USB stick or from the USB port on the panel (the USB host or
   direct-print function). Turn off any USB device function that is not needed.
3. **Panel lock.** Lock the control panel menus with the administrator password, so that settings cannot be
   changed at the panel.
4. **IPP only.** Enable IPP (IPP over HTTP, and IPPS if the printer offers TLS). Nothing else prints.
5. **Other protocols off.** Turn off raw port printing, LPD, WSD, FTP, Telnet, SMB printer sharing, and any
   printing over the web (email print, mobile print, remote print from a web portal).
6. **Discovery off.** Turn off the service advertisements that let phones find the printer (Bonjour or mDNS
   printer advertisement, and the AirPrint and Mopria options). Phones print through SiPSi, not directly.
7. **Cloud services off.** Turn off vendor cloud print, cloud registration and any cloud-connected services.
   Data does not leave the premises (see `docs/PHONE.md`).
8. **Network access limited.** Allow only the agent host to reach the printer. Use either:
   - an IP address filter (allow list) on the printer that lists `<agent-host-address>` only, or
   - a VLAN that carries the printer and the agent host, with no route from the guest network or the
     general office network.
   Both can be used together. The allow list is enough on a flat network; a VLAN is better when the
   network has one.
9. **Unused ports off** on the printer's switch port, when the switch supports it.
10. **Logs.** Keep the printer's job log on, so that a print that does not come from the agent can be seen.
11. Save the settings, then reboot the printer and check them again (a reboot can reset some options).

## 2. Canon printer (Remote UI)

Use this section for a Canon i-SENSYS model. The names below are those of the Remote UI; menu wording can differ
by model and firmware, so check the manual of the model that was bought.

1. Open the Remote UI from the agent host or the admin workstation (HTTPS only).
2. **System Manager PIN.** Set the System Manager ID and PIN. This is the administrator login. Store it in the
   parish password store.
3. **Wi-Fi and Wi-Fi Direct off.** Turn off the Wi-Fi Direct (Direct Connection) function, so that a phone or
   laptop cannot connect to the printer directly. If the printer is on the wired network, turn off the wireless
   interface as well.
4. **USB device off.** Turn off the USB device (direct print from a USB stick or from a USB-connected computer)
   where the model has that setting.
5. **Panel menu lock.** Turn on the panel menu lock (System Manager PIN needed to change settings at the panel).
6. **IPP only.** Under the network protocols, keep IPP on and turn off the other protocols listed in section 1.
   Turn off AirPrint and Mopria discovery.
7. **IPv4 address filter.** Set the IPv4 address filter to allow `<agent-host-address>` only (single address, no
   range). Turn the filter on.
8. Save, reboot the printer, and repeat the check of the settings in the Remote UI.

## 3. Agent host hardening

The agent runs on the host next to the printer (see `docs/AGENT.md`).

- **No listening port.** The agent makes one outbound WebSocket connection to the server and listens on nothing.
  The source is checked by `packages/agent/test/start.test.js`, which fails if the agent source opens a listening socket.
- **Printer URL checked at start.** The agent refuses to start (exit code 2) unless `SIPSI_PRINTER_URL` starts with
  `ipp://` or `ipps://`. Any other value, or no value, is refused. The test that proves it is
  `packages/agent/test/start.test.js` (it runs the real entry point) and `packages/agent/test/config.test.js`.
- **Outbound only.** Allow outbound connections from the agent host to the SiPSi server (HTTPS) and to the
  printer (IPP port) only. Deny all inbound connections to the agent host (default-deny firewall).
- **Service user.** Run the agent as its own unprivileged user (see the unit file in `docs/AGENT.md`).
- **Secrets.** The environment file is readable only by that user (`chmod 600`). The device token is never
  pasted into logs, tickets or chat.
- **Updates.** Deploy from the `main` branch only. Keep the host's operating system updated.
- **Physical.** The host sits in a locked room or cabinet where the public cannot reach its ports or its SD card.

## 4. Tablet kiosk (optional)

Only when a tablet is deployed. The tablet shows the SiPSi phone page in kiosk mode, at the sticker URL
(see `docs/PHONE.md`). No separate kiosk app is built. Use a device owner enrolment, so that the policies below
are enforced by the device.

- **Device owner and lock task.** Enrol the tablet as device owner. Run the browser in lock task mode, so that
  nothing else can be opened.
- **Policies** (device owner, set once by the deployer):
  - `DISALLOW_USB_FILE_TRANSFER`: no file transfer over USB.
  - `DISALLOW_DEBUGGING_FEATURES`: developer options and USB debugging off.
  - `DISALLOW_SAFE_BOOT`: no safe boot.
  - `DISALLOW_FACTORY_RESET`: no factory reset from the device.
- **Status bar and settings blocked.** The status bar is disabled and the settings application is blocked.
- **Kiosk URL only.** The browser may open only the kiosk URL (the sticker URL with `?kiosk=1`), through its managed
  URL allow list. Every other address is refused.
- **Reset.** The page resets to the first leaflet after 60 seconds without interaction (built into the page).
- **Quota.** The tablet uses the device quota (20 sheets per hour by default, see `docs/PHONE.md`).
- Record the tablet's device token in the device list, and revoke it in the admin page if the tablet is lost.

## 5. Final test

Run these three checks after the printer, the agent and the tablet (if any) are set up. Each must **fail**
(nothing prints). Record the date, the tester and the result in the deployment notes.

| Check | How | Expected result |
|---|---|---|
| USB stick | Put a PDF on a USB stick and plug it into the printer panel. | No print job, no menu option to print from the stick. |
| AirPrint | From a phone or laptop on the parish network, look for the printer and try to print directly. | The printer is not listed, and a direct print attempt does not print. |
| Guest laptop | From a laptop on the guest network (or any device outside the agent host's allow list), send a test print to the printer's IPP address. | The connection is refused or times out; no page prints. |

Then confirm the positive path: a job sent from the SiPSi admin page or the sticker page prints, and the
job appears in the admin job log. A lockdown is only checked when the positive path and all three negative checks are done.

## Records

- Keep the list of settings changed in section 1 or 2 with the date. Keep the administrator password in the
  parish password store only.
- Repeat the final test after every firmware update, every printer reset, and every change of the network.
