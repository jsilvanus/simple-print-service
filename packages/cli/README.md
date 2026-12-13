# sipsi: command line client for SiPSi

`sipsi` talks to a running SiPSi server over its HTTP API (`/api/v1`). It has no runtime dependencies: it uses the
global `fetch` and `node:util` `parseArgs`. It is part of this monorepo and is not published to npm (`"private": true`).

## Install and run

From the repository root:

```sh
pnpm install
node packages/cli/src/bin.js --help
```

To type `sipsi` directly, add a shell alias to your profile:
`alias sipsi='node /path/to/packages/cli/src/bin.js'`. Requires Node.js 24.

## Configuration

| Variable | Meaning |
|---|---|
| `SIPSI_URL` | Base URL of the server, for example `https://sipsi.example` (or with a path prefix such as `https://host/sipsi`). Required. Only `http:` and `https:` are accepted. |
| `SIPSI_TOKEN` | Tunnus bearer token. Sent as `Authorization: Bearer ...`. The leaflet routes (`/api/v1/leaflets`) accept it. |
| `SIPSI_COOKIE` | Admin session cookie, as `sipsi_admin=<value>`. Sent as the `Cookie` header. The admin routes (`/api/v1/admin/...`) accept only this. |

Set both when you use both kinds of command. `health` needs neither.

### Authentication, honestly

This is the state until service tokens land (see [docs/service-tokens-plan.md](../../docs/service-tokens-plan.md)):

- **Leaflet routes** take the Tunnus bearer token (`SIPSI_TOKEN`). The commands `leaflets create`, `upload`, `enable`,
  `disable` and `list` use them. `leaflets list --all` needs the bearer token on a server that has Tunnus configured,
  because the server then does not look at the session cookie for those routes.
- **Admin routes** (jobs, supplies, devices, vouchers, limits, sticker, generators, `leaflets order`,
  `leaflets delete`) accept only the admin session cookie for now. There is no bearer path for them yet.
  To get the cookie, sign in to the admin page in a browser, then copy the `sipsi_admin` cookie value from the
  browser's developer tools (the cookie is HttpOnly, so scripts cannot read it). It expires with the admin session
  (8 hours by default). Pass it as `SIPSI_COOKIE`.
- Both values are secrets. The CLI never prints them, and error messages carry only the server's `error` text.
  Keep them in your shell environment or a secrets store, not in the repository.

## Output

- Human output is a plain table or a short block of `label  value` lines.
- `--json` (on every command) prints the server's JSON answer, pretty-printed. On an error it prints
  `{"error": "...", "status": 403}` to stdout as well.
- Errors print one line to stderr, for example `sipsi: 403 admin sign-in required`.

Exit codes: `0` success, `1` the server answered with an error or could not be reached, `2` bad usage or missing
configuration.

## Commands

```sh
sipsi health                                   # is the service up?
sipsi leaflets list [--all]                    # --all includes inactive leaflets
sipsi leaflets create --title "Kesäjuhla" --description "Kutsu" --sides two-sided-long-edge
sipsi leaflets upload <id> ./kutsu.pdf         # multipart field "file", PDF only
sipsi leaflets order <id,id,id>                # listed ids first, the rest follow in their current order
sipsi leaflets enable <id>
sipsi leaflets disable <id>
sipsi leaflets delete <id>                     # refused (409) while print jobs refer to the leaflet
sipsi jobs list [--status QUEUED] [--limit 50] [--before CURSOR]
sipsi jobs cancel <id>                         # only while QUEUED and not yet sent to a printer
sipsi supplies                                 # printer state and supplies per device
sipsi devices list
sipsi devices create "Kirkon kone"             # prints the agent token once; save it then
sipsi devices revoke <id>
sipsi vouchers list
sipsi vouchers issue [--sheets 50] [--days 30] [--purpose "Kesäkirkko"]   # code and PIN shown once
sipsi vouchers revoke <id>
sipsi vouchers audit [id]                      # newest first; optionally for one voucher
sipsi limits get
sipsi limits set [--phone N] [--device N] [--global N]   # at least one; the change applies to the next check
sipsi sticker show
sipsi sticker rotate                           # the old sticker URL answers 404; phone sessions end
sipsi generators list
sipsi generators run <id>                      # church-year or event-list
```

`--sheets` is 1 to 500, `--days` 1 to 365, limits 0 to 10000, `--limit` 1 to 200.

## Examples

```sh
export SIPSI_URL=https://sipsi.example
export SIPSI_TOKEN=...            # Tunnus bearer token, for the leaflet commands
export SIPSI_COOKIE='sipsi_admin=...'   # admin session cookie, for the admin commands

sipsi leaflets create --title "Joulun ohjelma" --json | jq -r .id
sipsi leaflets upload "$ID" ./joulu.pdf
sipsi leaflets order "$ID,$OTHER_ID"
sipsi vouchers issue --sheets 20 --days 7 --purpose "Leirikoulu" --json > voucher.json
sipsi jobs list --status FAILED --json | jq '.items | length'
```

## Tests

```sh
pnpm --filter @simple-print/cli test
```

The tests start the real server app from `packages/server` on an embedded PGlite database, listening on a random port
on 127.0.0.1, and run the CLI functions against it. No network access beyond localhost is needed.

## Layout

- `src/bin.js`: the `sipsi` entry point (sets the exit code).
- `src/cli.js`: argument parsing, dispatch and error reporting. `main(argv, io)` returns the exit code.
- `src/client.js`: the HTTP client and the environment reader.
- `src/commands/*.js`: one module per resource; each command has its path, arguments, `run` and human `render`.
- `src/output.js`, `src/validate.js`, `src/errors.js`: small helpers.

## Licence

EUPL-1.2. See the repository [LICENSE](../../LICENSE).
