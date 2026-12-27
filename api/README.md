# Server Status - Go Implementation

Go-based HTTP server for retrieving server status information through RESTful API endpoints.

## Build the standalone application

From the repository root, install frontend dependencies and build:

```bash
cd app && pnpm install --frozen-lockfile && cd ..
./build.sh
```

The result is `build/server-status`: a Go executable with the production React
frontend embedded using `go:embed`. Go, Node.js and pnpm are build dependencies;
none is required to run the resulting executable. The optional Linux collector
is included as the `collect` subcommand and runs as a separate process.
Configuration and collected data remain external.

`./build.sh` forces real API mode with the same-origin `/api/` base URL, even if
`VITE_FAKE_API` or `VITE_API_URL` is set in the build environment. Builds use the
repository's `VERSION` file by default; set the `VERSION` environment variable to
override it. A frontend change requires rebuilding the executable.

Cross-compile, for example:

```bash
GOOS=linux GOARCH=arm64 ./build.sh
```

To prepare embedded assets before Go development or tests, run `./build.sh frontend`.
Then use `go build -o ../build/server-status .` or `go test ./...` from `api/`.
Compile the complete package (`.`), since the HTTP router is in a separate file.
The generated `api/web/dist/` directory is ignored by Git; a fresh checkout needs
this frontend build before Go compilation. Optional Make targets provide the same
workflow: `make install`, `make build`, and `make test`.
CI additionally uses `go test -race ./...`, which needs cgo and a C compiler.

## Configuration

`serve` reads `config.json` in the current working directory by default, or the
path supplied with `--config`; `collect` always requires `--config`. Both read
the same file. Copy [config.minimal.json](../deploy/config.minimal.json) to a
private location and set `server.users` and `server.secret` before starting.
The [configuration reference](../docs/configuration.md) describes every field
and which sections the dashboard's settings may change. Configuration is
never embedded in the executable. For a complete downloaded-binary installation
with systemd credentials, see the [installation guide](../docs/installation.md);
to upgrade from 6.x, the [7.0 migration](../docs/migration-7.0.md); to convert
5.x files, the [6.0 migration](../docs/migration-6.0.md).

## Run and CLI

```bash
./build/server-status serve --config /etc/server-status/config.json
./build/server-status serve --config /etc/server-status/config.json --listen 127.0.0.1:8080
./build/server-status collect --config /etc/server-status/config.json
./build/server-status config check --config /etc/server-status/config.json
./build/server-status config migrate --config old-config.json --collector old-collector.json > config.json
./build/server-status version
./build/server-status --help
./build/server-status serve --help
```

`serve` exposes the embedded dashboard at `/` and the authenticated API at
`/api/*` on the same listener. No static directory, Node server, or second
frontend port is needed. Configure HTTPS or your existing reverse proxy to forward
**all paths** to this listener. Keep the configured loopback bind when using
Tailscale Serve or another local proxy. For separate static hosting, proxy
`/api/` under the same browser origin; the API does not provide CORS. See the
[API contract](../docs/api-contract.md) for envelopes and session behavior.
Text assets are served gzip-compressed to clients that accept it.

`--listen` overrides the configured bind address; bracket IPv6 addresses, for
example `[::1]:4000`. `--api-only` disables static serving for Vite development
or deployments that intentionally keep separate frontend hosting.

`config check` validates the whole file and reports whether settings saved in
the dashboard currently replace its `monitoring` section. It does not open a
listener, start collection, print credentials, or check external services.
`config migrate` prints a converted 5.x configuration to standard output.
Validation failures and unknown commands exit with a nonzero status. `version`
and help do not require a configuration file. SIGINT/SIGTERM stop the HTTP server
with up to ten seconds to complete active requests.

`collect` takes one Linux telemetry sample without opening an HTTP listener.
Run it from the systemd timer with its own permissions. The HTTP service and
collector are separate processes using the same Go executable. Optional
integrations use system tools such as `systemctl`, `du`, `tailscale`, `gh`
and `psql`; see the [collector guide](../docs/collector.md).

## API Endpoints

All endpoints except `/api/auth` require authentication via JWT token.

### Authentication
**GET** `/api/auth`
- Authenticate using HTTP Basic Auth and receive JWT token
- Use Basic Authentication with username and password in the Authorization header
- Returns: JWT token for subsequent requests

### System Information
**GET** `/api/ok`
- Health check endpoint
- Returns: `"ok"`

**GET** `/api/system`
- Retrieve system information
- Returns: OS, platform, hostname, architecture, CPU info

**GET** `/api/memory`
- Retrieve memory usage information
- Returns: Total, used, free memory

**GET** `/api/load-average`
- Retrieve system load average
- Returns: 1, 5, and 15-minute load averages

**GET** `/api/file-system`
- Retrieve file system information
- Returns: Disk usage for mounted filesystems, including `available` bytes for
  ordinary processes (excluding reserved blocks). Utilization uses used plus
  available space, consistent with new collector history samples.

**GET** `/api/net`
- Retrieve network interface information
- Returns: Network interfaces and their statistics

**GET** `/api/services`
- Retrieve port check status
- Returns: Status of `monitoring.ports` (services listening on the configured
  ports of each configured host). Settings changed on the dashboard apply to
  the next request.
- Up to 16 connections are checked concurrently, with two-second connection
  timeouts and an eight-second request budget. Cancellation propagates to checks.
  An incomplete batch returns a source error, not an unchecked availability list.

## Optional operations telemetry

**GET** `/api/telemetry` returns the collector's current snapshot from
`collector.data_dir`. Without that setting it returns `{"data":{"enabled":false}}`.
Missing or invalid snapshots produce a generic error without exposing filesystem
paths.

**GET** `/api/history` returns the retained resource samples (about 24 hours)
as an array, or `[]` without a collector.

Both are served from memory until the collector writes a new version, support
`ETag`/`If-None-Match` and gzip, and require JWT authentication. See the
[collector guide](../docs/collector.md) for setup, data semantics and privacy
boundaries.

## Settings and modules

**GET** `/api/settings` returns the monitoring settings in force, the
configuration file's defaults, which settings were changed on the dashboard and
read-only server facts. **PATCH** changes or resets single settings
(`{"set": {"modules.software": false}, "reset": ["directories"]}`), saved under
`data_dir/panel/`; **DELETE** discards all of them. None of these can change
sign-in, the listener or the programs the collector may run. See the
[API contract](../docs/api-contract.md#settings).

Each endpoint above belongs to one or more
[modules](../docs/configuration.md#modules) and answers 404 while they are
turned off: `/api/services` (port checks), `/api/net`, `/api/load-average`,
`/api/memory`, `/api/file-system` and `/api/history`.

## Project structure

- `status.go`: CLI, configuration flags, listener and graceful shutdown.
- `server.go`: API routes and optional embedded dashboard handler.
- `settings.go`: settings endpoint and the module gate of the other endpoints.
- `config/`: the shared configuration file, validation, modules, settings
  changed on the dashboard and conversion of earlier formats.
- `collector/`: Linux collection and optional integrations, invoked only by CLI.
- `auth/`: JWT authentication.
- `mods/`: system metrics, port checks and the snapshot/history reader.
- `respond/`: the JSON response envelope.
- `web/web.go`: embedded frontend and static-file serving.
- `web/dist/`: generated production build, not tracked in Git.

## Authentication

Authentication attempts are limited to five per minute per direct peer IP.
Ephemeral source ports and client-supplied forwarding headers do not change that
bucket. Clients behind the same reverse proxy peer share this limit.

The server uses JWT (JSON Web Tokens) for authentication. To access protected endpoints:

1. Obtain a token by sending credentials to `/api/auth`
2. Include the token in the `Authorization` header for subsequent requests:
   ```
   Authorization: Bearer <token>
   ```

## Dependencies

- Native Go standard library for most functionality
- Third-party packages as specified in `go.mod`

## Licence

MIT
