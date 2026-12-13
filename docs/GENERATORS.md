# Generators

Generators make leaflets from a source, on a schedule or on demand. Two exist:

| Id | Label (admin) | Makes | Source |
|---|---|---|---|
| `church-year` | Kirkkovuosi (sunnuntain tiedot) | One sheet for one day: day name, church-year season, liturgical colour, readings (OT, epistle, gospel), psalm, collect, hymn suggestions | A JSON endpoint, env `SIPSI_ANNO_URL` (optional bearer `SIPSI_ANNO_TOKEN`) |
| `event-list` | Tapahtumalista | Upcoming events, grouped by day, cut to one page, with a "Ja lisää" note | A JSON endpoint from SiEvE (simple-event-funnel, fed from the church events calendar), set in the generator config |

A generated sheet is a normal leaflet: it has a stored PDF, it shows in the admin library and on the phone
page, and it can be ordered and hidden like any other. It is flagged with `generatedKind`
(`church-year` or `event-list`). A run **refreshes the PDF in place**: the leaflet keeps its id and its position,
and no second leaflet is made. If the admin deletes the generated leaflet, the next run makes a new one.

## Settings (environment)

| Variable | Default | Meaning |
|---|---|---|
| `SIPSI_ANNO_URL` | unset | Church-year source URL (placeholder: set it in the deployment, never in the repo). Without it the church-year run fails with a message. |
| `SIPSI_ANNO_TOKEN` | unset | Optional bearer token for `SIPSI_ANNO_URL`. Secret. |
| `SIPSI_GENERATORS_INTERVAL_MIN` | `60` | Minutes between scheduled runs of the enabled generators. `0` turns the scheduler off (runs still work from the admin page). |

The event list has no environment setting: its URL and optional token are in its generator config (below).

## Admin page

Section **Generaattorit** shows each generator: enabled or not, whether its source is set, the last run (UTC),
the leaflet it feeds, and the last error. It has an enable checkbox, **Aja nyt** (run now) and the config as JSON.
Validation errors of the config are written to the aria-live region under the list; a config that does not check
is not saved.

API (admin session required, 403 otherwise):

- `GET /api/v1/admin/generators`: every generator. The event-list token is never sent; it appears as `********`.
- `PUT /api/v1/admin/generators/{id}`: body `{ "enabled": true, "config": { ... } }`, either or both. Unknown fields
  are refused (400). Sending back `********` for the token keeps the stored token.
- `POST /api/v1/admin/generators/{id}/run`: runs now. 409 when the generator is disabled or already running.
  A failed run still answers 200 with `lastError` set, so the page can show the reason.

## Config

Stored per generator as JSON. Every key is optional; defaults apply. Unknown keys are refused.

### church-year

```json
{
  "weekday": 7,
  "date": null,
  "format": "A5",
  "mapping": {
    "dayName": "name",
    "season": "season",
    "colour": "colour",
    "ot": "readings.ot",
    "epistle": "readings.epistle",
    "gospel": "readings.gospel",
    "psalm": "readings.psalm",
    "collect": "collect",
    "hymns": "hymns"
  }
}
```

- `weekday`: 1 (Monday) to 7 (Sunday). The sheet is for the first such day on or after today (Helsinki time).
- `date`: an explicit `YYYY-MM-DD`. It wins over `weekday`.
- `format`: `A5` or `A4`, portrait.
- `mapping`: where the fields are in the source's answer, as dotted paths (`readings.gospel`, `items.0.title`).
  A path set to `""` is not used. A path that does not exist gives no field, and it is not an error by itself;
  the run fails only when no field at all is found (the message says to check the mapping).

The source is asked with `GET <SIPSI_ANNO_URL>?date=YYYY-MM-DD`, with the bearer token when set. The default
mapping is for a plausible anno-api shape (`{ "name", "season", "colour", "readings": { "ot", "epistle", "gospel", "psalm" }, "collect", "hymns" }`).
Check it against the real answer once, and change the mapping in the admin page if the names differ.
English colour names (white, green, red, violet, black, gold and others) are shown in Finnish; other text
is shown as it is. Reading values may be plain text or an object with `reference` and `text`. Hymn entries may be
text or `{ "number", "title" }`.

### event-list

```json
{
  "url": "",
  "token": "",
  "query": { "venue": "", "org": "", "days": 14 },
  "mapping": {
    "items": "items",
    "title": "title",
    "start": "start",
    "end": "end",
    "place": "place",
    "description": "description",
    "url": "url"
  },
  "format": "A5",
  "moreUrl": ""
}
```

- `url`: the source URL. Empty until set (placeholder); the run fails with a message until then. http or https only.
- `token`: optional bearer token. Stored in the database as part of the config; the admin page shows only the mask.
- `query`: sent as `venue`, `org` and `days` (default 14, 1 to 365). Empty `venue` or `org` is not sent.
- `mapping`: `items` is the path of the events array in the answer. `title` and `start` are required; `start` must be
  an ISO date-time with an offset (for example `2026-12-14T18:00:00+02:00`). Items without a title or a usable start are skipped.
  Only http(s) links are kept.
- `format`: `A5` or `A4`.
- `moreUrl`: a short link printed as `Ja lisää: <moreUrl>` at the end. No spaces. Empty: no note.

Events are grouped by day in Helsinki time: a heading such as `ma 14.12.`, then one line per event such as
`klo 18  Adventtikonsertti, Kirkko` (`klo 18–20` when an end time on the same day is given; `klo 18.30` for half hours).
Events that started before today are left out. The list is cut to what fits on one sheet, the largest number
that gives one page, and the sheet then says that not all events fit.

## Sheets

The PDF renderer (`src/generators/pdf-sheet.js`) uses pdf-lib with the standard Helvetica fonts (no font files,
no network). Text is wrapped by measured width, headings are kept with the text under them, and long sheets break onto
new pages with a page number. Finnish letters (ä, ö, å and their capitals) and common punctuation work. A character the
font cannot show (for example an emoji) is written as `?`, and the run still succeeds.

## Runs and failures

- The scheduler runs every enabled generator once per interval, one after another. A run that is still going is not started again.
- A run is: fetch the source, build the sheet, render the PDF, refresh (or create) the leaflet, store the time.
- Any failure is stored in `last_error` (shown on the page) and the leaflet is left as it was. The next good run clears it.
  Server errors other than the known ones are logged, and the admin sees only "generator failed (see the server log)".
- Sources: a 10-second timeout, no redirects (a 3xx answer is an error, so the request never reaches another host),
  a 512 KB answer limit, and JSON only.
- A disabled generator is not run by the scheduler and the run button refuses it (409).

## Database

Migration 3 adds `leaflets.generated_kind` and `leaflets.generated_at`, and the table `generators` (one row per id:
`enabled`, `config_json`, `leaflet_id`, `last_run_at`, `last_error`). The rows are created on start-up, disabled.

## Tests

`packages/server/test/pdf-sheet.test.js`, `church-year.test.js`, `event-list.test.js`, `generators.test.js` and
`admin-generators.test.js`. The sources are a local fake HTTP server (`test/fake-source.js`, 127.0.0.1 only); the
database is PGlite. No test uses the network.
