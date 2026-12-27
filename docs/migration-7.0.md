# Migrating to 7.0

7.0 rebuilds the dashboard around **modules**: every part of it can be turned
off, for the whole server or on one device. Settings moved to their own area
and apply as they are changed. The configuration file, the units, sessions and
the retained history are compatible with 6.x: upgrading replaces the executable
only.

## What changes

| 6.x | 7.0 |
| --- | --- |
| configuration format 2 | [format 3](configuration.md); format 2 files are still read |
| `monitoring.tailscale` | `monitoring.modules.tailscale` |
| everything is always shown | `monitoring.modules` and Settings → Modules |
| fixed alert thresholds (85% CPU and disk, 90% memory, 14 days) | `monitoring.alerts` |
| `<data_dir>/panel/monitoring.json`: a whole saved section | `<data_dir>/panel/settings.json`: only the settings that were changed |
| `GET`/`PUT`/`DELETE /api/config` | `GET`/`PATCH`/`DELETE /api/settings` |
| snapshot `schema_version: 2` | `schema_version: 3`, with `modules`; sections of modules that are off are `null` |
| theme stored in the browser | theme, accent, time format, start page, refresh interval, hidden modules and Overview sections stored in the browser |

## Steps

Run as root. Keep the previous executable until the new version is confirmed.

```sh
cp -a /opt/server-status/server-status /opt/server-status/server-status.6
/opt/server-status/server-status.new config check --config /etc/server-status/config.json
install -o root -g root -m 0755 server-status.new /opt/server-status/server-status
systemctl start server-status-collector.service
systemctl restart server-status.service
```

`config check` must pass with the existing file before anything is replaced.
Run the collector once before restarting the service, as above: the 7.0
service reads only the 7.0 snapshot, so the dashboard reports the collector as
unavailable until the first run has written it. Resource history, task
outcomes and cached directory sizes are kept.

Nothing else has to change:

- **The configuration file** may stay in format 2. To move it to format 3
  (needed only to write `modules` or `alerts` in the file rather than on the
  dashboard), convert it and check the result before putting it in place:

  ```sh
  /opt/server-status/server-status config migrate --config /etc/server-status/config.json > /etc/server-status/config.v3.json
  chmod 0600 /etc/server-status/config.v3.json
  /opt/server-status/server-status config check --config /etc/server-status/config.v3.json
  ```

- **Settings saved by the 6.x dashboard** keep applying. 7.0 reads
  `panel/monitoring.json` and treats every value in which it differs from the
  configuration file as a changed setting. The first change made in 7.0 writes
  `panel/settings.json`, which is used from then on. The 6.x file is never
  modified or removed; delete it yourself once a rollback is no longer wanted.
- **The systemd units** are unchanged.
- **Sessions** stay valid; nobody has to sign in again. The theme chosen in a
  browser is kept.

## Behaviour changes

- **Tailscale is a module** and, as before, off unless it was switched on.
  Everything else is on, so the dashboard shows what it showed before until
  something is turned off.
- **Empty sources no longer need to stay on screen.** A host without
  databases, tunnels or backup storage can turn those modules off instead of
  showing "not configured" cards. A module that is off is not measured and its
  API endpoints answer 404.
- **Settings apply immediately** and one at a time. There is no Save button,
  and a setting that was not changed keeps following the configuration file.
  In 6.x a saved section replaced the file's section as a whole.
- **Alert thresholds are settings.** The defaults are the 6.x values.
- **The Overview is made of sections** that each browser can turn off, and it
  gained summaries of storage, connectivity, top processes and software
  updates.
- **API clients**: `/api/config` is gone; use `/api/settings`. A snapshot
  consumer must accept `schema_version: 3` and `null` sections. See the
  [API contract](api-contract.md).

## Rollback

```sh
install -o root -g root -m 0755 /opt/server-status/server-status.6 /opt/server-status/server-status
systemctl start server-status-collector.service
systemctl restart server-status.service
```

6.x needs the format 2 configuration file: if the file was converted, restore
the previous one first. It reads its own `panel/monitoring.json`, which 7.0
left as it was, and ignores `panel/settings.json`; settings changed in 7.0 are
therefore not carried back. The collector run rewrites the snapshot in the 6.x
form, and the history file is the same in both versions.
