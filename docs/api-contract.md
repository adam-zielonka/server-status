# API and telemetry contract

The API is listed in the [API guide](../api/README.md). Send HTTP Basic
credentials to `/api/auth`; a successful JSON response has `data.token`. Send
that JWT as `Authorization: Bearer <token>` on all other endpoints, including
`/api/ok`. Use HTTPS outside a trusted local connection. Sessions default to 12
hours (`server.session_ttl_seconds`); changing a user's password or the signing
secret invalidates the affected sessions.

Successful API responses wrap the result as `{"data": ...}`. Failures from
authentication or endpoint handlers use `{"errors":["..."]}` with an HTTP
error status: 400 for rejected settings, 401 for authentication, 404 for the
endpoints of a module that is turned off, 409 when settings cannot be changed
on the server, 429 for rate limiting and 500 for source errors.
Empty `errors` and absent `data` may be omitted. Unsupported methods return 405
with an `Allow` header; unknown paths return 404. These routing errors need not
use the JSON envelope. Do not depend on error text as a stable identifier.

## Telemetry and history

When no `collector.data_dir` is configured, `/api/telemetry` returns
`{"data":{"enabled":false}}` and `/api/history` returns `{"data":[]}`. An
enabled snapshot uses `schema_version: 3`, `enabled: true` and a `collected_at`
timestamp. Missing, unreadable or invalid snapshot envelopes produce an error
rather than a disabled response. The API checks the envelope, not every producer
field; the dashboard validates the fields it consumes. See
[frontend types](../app/src/types.ts) and the [collector guide](collector.md)
for fields and measurement semantics.

`modules` maps every [module](configuration.md#modules) to whether it was on
when the snapshot was written. The section of a module that is off is `null`
(`resources`, `services`, `processes`, `tailscale`, `directories`, `jobs`,
`databases`, `tunnels`, `software`, `backup_stores`); `container` is always
present. A consumer must treat `null` as "not monitored", not as an empty or
healthy source.

`resources` is the current sample. `/api/history` returns the retained samples
of the same shape, oldest first, covering about 24 hours; the dashboard requests
it only on pages that chart it. `directory_bytes` appears on a sample only when
that directory was measured. `processes.items` and `processes.groups` list each
process and group once; clients sort them. `config_error` is set when settings
saved in the dashboard were rejected and the file's `monitoring` section is in
use.

Both endpoints send an `ETag` and answer a matching `If-None-Match` with 304
and no body, and compress the body with gzip when the client accepts it. The
dashboard polls more often than the collector runs, so most polls transfer
nothing. Responses remain `Cache-Control: no-store`: clients keep the validated
payload in memory, not in a shared or disk cache.

Producers use RFC 3339 timestamps, preserve unknown or unavailable measurements
as null or omitted where supported by the types, and never substitute zero for
an unknown value. Disabled, failed and stale sources are distinct states.
Resource history contains observed samples and gaps, not interpolated values. A
backup size does not establish verification or restoreability.

## Settings

`GET /api/settings` returns what the dashboard's settings show:

| Member | Content |
| --- | --- |
| `editable` | whether settings can be changed on this server |
| `values` | the `monitoring` section in force, defaults filled in |
| `defaults` | the configuration file's section: what a reset returns to |
| `overrides` | sorted paths of the settings changed on the dashboard |
| `updated_at` | when they were last changed, or `null` |
| `error` | set when saved settings were rejected and the file is in use |
| `server`, `collector` | read-only facts: listener, session lifetime, user names, data directory, sampling interval, registered commands |

It never includes passwords or the signing secret.

`PATCH /api/settings` takes `application/json` with either or both members:

```json
{ "set": { "modules.software": false, "alerts.disk_percent": 70 }, "reset": ["directories"] }
```

`set` gives new values and `reset` returns settings to the file's value. A
setting is named by its path below `monitoring`; only the paths listed in the
[configuration reference](configuration.md#monitoring) exist, so a request
cannot reach `server` or `collector`. A list is replaced as a whole. The result
is validated together with the rest of the section: invalid settings return 400
with one message per problem, prefixed by the field path, and change nothing.
`DELETE /api/settings` discards every saved setting. Both return the same
payload as GET. On a server without a writable settings directory they return
409. See [who may change what](configuration.md#who-may-change-what).

`/api/config` of 6.x no longer exists.

## Modules

`/api/services` (port checks), `/api/net`, `/api/load-average`, `/api/memory`,
`/api/file-system` and `/api/history` answer 404 while the modules they serve
are turned off; `/api/system`, `/api/telemetry`, `/api/settings`, `/api/ok` and
`/api/auth` are always available. The dashboard reads `values.modules` first
and does not request what is off.

## Hosting

The embedded dashboard and API share an origin. For a separate static frontend,
serve it at the same origin as a reverse proxy forwarding `/api/` to the API.
Changing `VITE_API_URL` does not add CORS support to the API. Requests carry a
bearer token rather than a cookie, so the settings endpoints are not exposed to
cross-site request forgery.

## Checking the contract

Run `sh scripts/check-contract.sh` from the source checkout to generate
synthetic telemetry, history and settings payloads with the real Go producers
and validate them with the dashboard's runtime validator. The same check runs
in CI. To validate an existing snapshot privately, use
`node app/scripts/validate-telemetry.mjs /private/path/telemetry.json` with Node
24+; it prints only `PASS` or `FAIL` and exits 0 or 1. It does not collect or
upload data.
