# Migrating to 6.0

6.0 replaces the two configuration files with one, moves resource history out
of the snapshot, and adds the Settings page. Sessions and credentials are
unchanged: nobody has to sign in again.

## What changes on disk

| 5.x | 6.0 |
| --- | --- |
| `/etc/server-status/config.json` (API) and `collector.json` | one `/etc/server-status/config.json`, [format 2](configuration.md) |
| `snapshot_file`, `state_file`, `telemetry_file` | `collector.data_dir` with fixed file names |
| history inside the snapshot and the state file | `data_dir/history.ndjson` |
| `/var/lib/server-status-collector/` | unused; remove after upgrading |
| `software.tools[].executable` | `collector.commands` entry, referenced by `command` |
| `units`, `jobs`, API `services`/`hosts` | `monitoring.services`, `monitoring.tasks`, `monitoring.ports` |
| `sample_interval_seconds` | `collector.sample_interval_seconds` |
| `directory_interval_seconds`, `github_interval_seconds`, `software.interval_seconds` | `monitoring.intervals.*` |
| `mysql_config_file` | `config_file` |

## Steps

Run as root. Keep the previous executable, both old configuration files and the
data directories until the new version is confirmed.

```sh
systemctl stop server-status-collector.timer
cp -a /etc/server-status /root/server-status-config-5.x
/opt/server-status/server-status.new config migrate \
  --config /etc/server-status/config.json \
  --collector /etc/server-status/collector.json > /etc/server-status/config.v2.json
chmod 0600 /etc/server-status/config.v2.json
/opt/server-status/server-status.new config check --config /etc/server-status/config.v2.json
```

Read the notes printed by `config migrate`. If the snapshot was not already
`telemetry.json` inside a directory readable by the service group, move it to
`<data_dir>/telemetry.json` now. Then install the executable, the converted
file and all three [units](../deploy/) (the collector unit no longer has a
separate state directory; the service unit gains the writable panel directory):

```sh
install -o root -g root -m 0755 server-status.new /opt/server-status/server-status
mv /etc/server-status/config.v2.json /etc/server-status/config.json
install -o root -g root -m 0644 deploy/server-status.service deploy/server-status-collector.service deploy/server-status-collector.timer /etc/systemd/system/
systemctl daemon-reload
systemctl start server-status-collector.service
systemctl restart server-status.service
systemctl start server-status-collector.timer
```

The first 6.0 collection imports the retained 24-hour history from the existing
snapshot and keeps observed task outcomes, last service errors and cached
directory sizes. It refreshes software checks once. CPU readings appear from the
second collection, because CPU is now averaged between runs. Afterwards remove
`/etc/server-status/collector.json` and `/var/lib/server-status-collector/`.

## Behaviour changes

- **CPU is an average over the sampling interval**, for the overview, history
  and per-process values, instead of a one-second burst sample. The collector no
  longer waits a second on every run. The first run after installation, a reboot
  or a pause longer than five intervals reports CPU as unavailable once.
- **Databases are checked at `intervals.remote_seconds`** (default five minutes)
  rather than every minute.
- The snapshot is schema version 2: `history`, `cpu_capacity` and `sample_at`
  are gone, `resources` holds the current sample, and `processes` lists each
  process and group once (`items`, `groups`). History is served by
  `/api/history`. The legacy CPU peak metadata is dropped.
- `telemetry_file`, `snapshot_file` and `state_file` are replaced by
  `collector.data_dir`; `collect` and `config check` take the same file, and
  `config check --collector` is gone.
- An explicit `"session_ttl_seconds": 0` now means the default.
- The ignored legacy keys `external` and `agent_queue` are rejected like any
  other unknown field. `config migrate` drops them.

## Rollback

Stop the units, restore the previous executable, the two saved configuration
files and the previous units, then start them. 5.x does not read
`history.ndjson`: it starts a new history from its own state file if that was
kept. Panel settings in `<data_dir>/panel/` are ignored by 5.x.
