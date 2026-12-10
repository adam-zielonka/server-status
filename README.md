# Server Status

Server monitoring dashboard and REST API, distributed together as a standalone Go executable with an embedded React frontend.

Try the [interactive demo](https://adam-zielonka.github.io/server-status/) with synthetic data.

![Server Status dashboard with synthetic demo data](app/img/server-status.png)

*The screenshot uses fictional demo data; no private server information is shown.*

## Build and run

Download the Linux amd64 or arm64 executable from the
[latest release](https://github.com/adam-zielonka/server-status/releases/latest),
or build from source below. Each release includes SHA-256 checksums.

Requires Go (see `api/go.mod`), Node.js 24–26 and pnpm 12 to build:

```bash
cd app && pnpm install --frozen-lockfile && cd ..
./build.sh
./build/server-status config check --config /path/to/config.json
./build/server-status serve --config /path/to/config.json
```

Open the configured HTTP address to use the dashboard. The executable serves both
`/` and `/api/*`; Node.js and pnpm are not needed at runtime. One
[configuration file](docs/configuration.md) is shared by the dashboard and the
optional collector and stays outside the executable; start from
[`deploy/config.minimal.json`](deploy/config.minimal.json). Use `serve --help`
for listener options and API-only mode, or `version` for build information. See
the [API guide](api/README.md) for cross-compilation and reverse proxies.
The optional Linux collector is included as `collect` and runs separately through
systemd using the same executable; see the [collector guide](docs/collector.md)
for optional system-tool integrations.

What is monitored (ports, services, directories, tasks, databases, tunnels,
software) can be edited on the dashboard's **Settings** page. Sign-in, the
listener and the programs the collector may run are managed only in the
root-owned file; see [who may change what](docs/configuration.md#who-may-change-what).

## Documentation

- [Installation](docs/installation.md), [configuration reference](docs/configuration.md),
  [6.0 migration](docs/migration-6.0.md) and [API contract](docs/api-contract.md)
- [REST API (Go)](api/README.md)
- [Web Application (React + TypeScript + Vite)](app/README.md), with shadcn/ui components.
- [Optional operations monitoring](docs/collector.md): service health, top
  processes, container allocation, Tailscale status, resource history, directory
  growth, scheduled tasks/backups and software update availability. Host configuration and collected data
  stay outside the public repository; the demo uses synthetic examples.
- [6.0 audit](docs/audit-2026-12-10.md): findings, measurements and decisions.
  Earlier reviews and release notes are in the [archive](docs/archive/README.md).
- `deploy/`: example configuration and systemd units.

Optional backup storage monitoring accepts sanitized JSON measurements from a
separate backup checker. Storage shows capacity, available space, retained copy
count and the latest backup copy size; Overview flags capacity issues and expired
measurements. Pair it with a backup job in Tasks to monitor schedule/failures.
See [collector configuration](docs/collector.md#backup-storage-measurements).

## License

MIT
