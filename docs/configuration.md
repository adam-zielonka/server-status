# Configuration

Server Status reads **one JSON file**, shared by the HTTP service (`serve`) and
the collector (`collect`). The examples are [`deploy/config.minimal.json`](../deploy/config.minimal.json)
and [`deploy/config.example.json`](../deploy/config.example.json), a catalog of
every optional section. Validate a file without starting anything:

```sh
server-status config check --config /etc/server-status/config.json
```

The file is strict JSON: unknown, duplicate or differently-cased fields and
trailing data are rejected. Errors name the field (`monitoring.tasks[2].unit: …`)
and never repeat a value, because the file holds credentials.

```json
{
  "version": 3,
  "server":     { "listen": "127.0.0.1:4000", "secret": "…", "users": [ … ] },
  "collector":  { "data_dir": "/var/lib/server-status" },
  "monitoring": { … }
}
```

## Who may change what

| Section | Holds | Changed by |
| --- | --- | --- |
| `server` | listener, sign-in users, signing secret | root, in the file |
| `collector` | data directory, sampling cadence, **programs the collector may run** | root, in the file |
| `monitoring` | what is observed and reported: modules, alerts, ports, services, directories, tasks, … | root in the file, **or the dashboard's settings** |

The collector usually runs as root while the dashboard is reachable by anyone
who can sign in. The dashboard therefore changes `monitoring` only, and nothing
in `monitoring` can name a program: software checks refer to an entry of
`collector.commands` by name. A stolen dashboard password can change what is
measured; it cannot make the collector execute something new, change the
listener, or read or replace credentials.

### Settings changed on the dashboard

The file's `monitoring` section holds the **defaults**. Each setting changed on
the dashboard is saved on its own, in `<data_dir>/panel/settings.json`, and
only while it differs from the file:

```json
{ "version": 3, "overrides": { "modules.software": false, "alerts.disk_percent": 70 } }
```

A setting is one value addressed by its path below `monitoring`: a switch, a
number or one whole list (`services`, `ports.services`, `software.tools`, …).
Settings that were not changed keep following the file, so editing the file
still takes effect for them. "Reset to default" on a setting removes its entry;
"Restore defaults" removes all of them. A change takes effect as soon as it is
made: there is no separate save step.

The collector treats the saved settings as untrusted input: the file is
size-bounded, never followed through a symbolic link, strictly parsed, limited
to known settings and validated together with the file's section on every run.
If it is rejected, the file's `monitoring` section is used and the dashboard
shows a warning. `config check` reports which settings are overridden.

The service applies a change to the next request; the collector uses it on its
next run. Changes to `server` or `collector` need a service restart.

Some settings belong to a browser rather than to the server: theme, accent
color, time format, start page, refresh interval, modules hidden on one device
and the sections of the Overview. They are kept in that browser's local storage
and are never sent to the server.

## `server`

| Field | Default | Meaning |
| --- | --- | --- |
| `listen` | required | `host:port`; IPv6 in brackets (`[::1]:4000`), empty host for all interfaces. Keep it on loopback behind an HTTPS proxy. `serve --listen` overrides it. |
| `secret` | required | Random signing secret for sessions, e.g. `openssl rand -hex 32`. |
| `users` | required | One or more `{ "name", "password" }`. Names are unique, without colons. |
| `session_ttl_seconds` | 43200 | Session lifetime, 300–604800. |

Changing a password or the secret invalidates the affected sessions.

## `collector`

| Field | Default | Meaning |
| --- | --- | --- |
| `data_dir` | empty | Absolute directory for collector output. Empty means the collector is not installed: the dashboard then shows host metrics and port checks only, and server settings are read-only. |
| `sample_interval_seconds` | 60 | The cadence of `server-status-collector.timer` (10–3600). Only used to judge whether data is stale; change it together with `OnUnitActiveSec`. |
| `commands` | built-ins | Name → trusted absolute executable. Overrides a built-in or registers a program for a software check. |
| `github_config_dir` | empty | Private GitHub CLI configuration directory. Empty keeps the invoking account's `gh` defaults. |

Built-in commands: `systemctl`, `du`, `gh`, `psql`, `tailscale`,
`systemd-detect-virt`, `apt`, `apt-cache`, `dpkg`, `dpkg-query` (all
`/usr/bin/<name>`) and `runuser` (`/usr/sbin/runuser`). Names are lowercase
letters, digits, `.`, `_` and `-`. Validation checks path syntax; it does not
prove an executable exists. Only root should control these files.

Files in `data_dir` have fixed names:

| File | Mode | Content |
| --- | --- | --- |
| `telemetry.json` | 0640 | current snapshot, replaced atomically each run |
| `history.ndjson` | 0640 | one resource sample per line, about 24 hours |
| `state.json` | 0600 | counters from the previous run |
| `collector.lock` | 0600 | prevents concurrent runs |
| `panel/settings.json` | 0600, owned by the service user | settings changed on the dashboard |
| `panel/monitoring.json` | 0600 | settings saved by 6.x; read until the first change made in 7.0, never modified |

## `monitoring`

Every list is optional. Entry names are display labels and must be unique
within their list, because retained observations are matched by name.

| Field | Meaning |
| --- | --- |
| `ports.hosts`, `ports.services[]` | TCP checks made by the HTTP service: each `{ "name", "port" }` on each host. |
| `intervals.directories_seconds` | Directory scan cadence, default 900 (60–86400). |
| `intervals.remote_seconds` | GitHub workflow and database check cadence, default 300 (60–86400). |
| `intervals.software_seconds` | Software check cadence, default 21600 (3600–604800). |
| `cpu_capacity_cores` | Optional calibration when a host CPU limit is hidden from the container. |
| `modules.<id>` | Turns one part of the dashboard on or off; see [modules](#modules). |
| `alerts.*` | When a reading becomes an issue; see [alerts](#alerts). |
| `services[]` | Long-running systemd units: `{ "name", "unit", "user"? }`. `user` selects that account's user manager. |
| `directories[]` | `{ "name", "path" }`, measured with `du -sx`. |
| `tasks[]` | Scheduled work. `kind: "systemd"` with `unit`, optional `user` and `timer`; or `kind: "github"` with `repository` (`owner/repo`) and `workflow`. Optional `category` (default `maintenance`; `backup` groups backups) and `max_age_seconds` (default 86400) after which a task without a success is overdue. |
| `databases[]` | Capacity checks with `name` and `limit_bytes`. `kind: "postgres"` (default) with libpq `service` and `service_file`; `kind: "mysql"` or `"mariadb"` with `config_file`. See the [collector guide](collector.md#database-capacity). |
| `tunnels[]` | Local cloudflared connectors: `{ "name", "hostnames", "metrics_port", "expected_connections"? }` (default 4). Empty `hostnames` are read from the connector. |
| `discover_tunnels` | `true` adds running cloudflared connectors with a loopback `--metrics` address; `tunnels[]` entries win for the same port. |
| `backup_stores[]` | `{ "name", "status_file", "max_age_seconds" }` read from a separate backup checker (60–604800). |
| `software.apt` | `true` lists upgradable APT packages. |
| `software.tools[]` | `{ "name", "kind", "command"?, … }`. `kind` is `npm` (`package`, optional `channel`), `github` (`repository`), `node`, `go`, `apt` (`package`, no command) or `manual`. `command` names an entry of `collector.commands`; it runs only with `--version`, or `version` when `version_command` is `"version"`. |

Limits: 64 entries per list (24 software tools, 32 port-check hosts). Semantics
of each measurement are in the [collector guide](collector.md).

### Modules

A module is one part of the dashboard. Turning it off in `monitoring.modules`
(or under Settings → Modules, "Off for everyone") stops the work behind it: the
collector skips the measurement, the API answers 404 for its endpoints and
every dashboard hides its pages, cards and issues. Lists configured for a
module are kept and apply again when it is turned back on. "Hidden on this
device" only hides a module in one browser; the server keeps monitoring it.

| Module | Shows | Default |
| --- | --- | --- |
| `resources` | CPU, memory and disk tiles, resource history | on |
| `services` | systemd units from `services[]` | on |
| `ports` | TCP checks from `ports` (`/api/services`) | on |
| `processes` | top processes and groups | on |
| `filesystems` | mounted filesystems (`/api/file-system`) | on |
| `directories` | directory sizes and growth | on |
| `databases` | database capacity | on |
| `backup_stores` | backup storage measurements | on |
| `network` | network interfaces (`/api/net`) | on |
| `tailscale` | local Tailscale state and Serve routes | **off** |
| `tunnels` | Cloudflare Tunnel connectors | on |
| `system` | host, load average and container allocation | on |
| `tasks` | scheduled tasks and backups | on |
| `software` | software update checks | on |

Only the modules to change need to be listed:
`"modules": { "tailscale": true, "software": false }`. `/api/memory`,
`/api/file-system` and `/api/history` serve more than one module and stay
available while any of them is on.

### Alerts

| Field | Default | Meaning |
| --- | --- | --- |
| `alerts.cpu_percent` | 85 | CPU utilization reported as an issue (1–100). |
| `alerts.memory_percent` | 90 | Memory utilization reported as an issue (1–100). |
| `alerts.disk_percent` | 85 | Root filesystem use reported as an issue (1–100). |
| `alerts.software_updates` | `true` | Report available software updates as an issue. |
| `alerts.tailscale_key_days` | 14 | Days before the Tailscale node key expires when it is reported (0–365; 0 reports only an expired key). |

Alerts decide what the dashboard lists as an issue; they do not send
notifications.

## Earlier formats

Version 2 files (6.x) are read as they are; their `monitoring.tailscale`
switch is the `tailscale` module. Converting is optional:

```sh
server-status config migrate --config /etc/server-status/config.json > /etc/server-status/config.v3.json
```

The two 5.x files are converted with the same command and `--collector`:

```sh
server-status config migrate \
  --config /etc/server-status/config.json \
  --collector /etc/server-status/collector.json > /etc/server-status/config.v3.json
```

The converted document goes to standard output and follow-up notes to standard
error. See the [7.0](migration-7.0.md) and [6.0](migration-6.0.md) migration
guides.
