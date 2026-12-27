# Installing Server Status

This Linux installation uses the downloaded executable for both the embedded
dashboard/API and the optional collector. It requires systemd with
`LoadCredential` support; collector metrics also require cgroup v2. Run the
following as root on the target host. Obtain the matching Linux amd64 or arm64
binary and SHA256SUMS from the
[release](https://github.com/adam-zielonka/server-status/releases), verify the
binary against that release's checksum, and substitute its local filename below.
Obtain the example configuration and units from the same release source tree.
Upgrading from 6.x? See the [7.0 migration guide](migration-7.0.md); from 5.x,
the [6.0 guide](migration-6.0.md) first.

```sh
sha256sum -c SHA256SUMS --ignore-missing
systemctl --version
getent group server-status >/dev/null || groupadd --system server-status
id server-status >/dev/null 2>&1 || useradd --system --gid server-status --no-create-home --shell /usr/sbin/nologin server-status
install -d -o root -g root -m 0755 /opt/server-status
install -o root -g root -m 0755 ./server-status-linux-amd64 /opt/server-status/server-status
install -d -o root -g root -m 0700 /etc/server-status
install -o root -g root -m 0600 deploy/config.minimal.json /etc/server-status/config.json
install -d -o root -g server-status -m 2750 /var/lib/server-status
install -o root -g root -m 0644 deploy/server-status.service deploy/server-status-collector.service deploy/server-status-collector.timer /etc/systemd/system/
```

Check that `sha256sum` actually checked the intended binary, and use the filename
for your architecture. Edit `/etc/server-status/config.json` before starting:
replace the example username and password with unique, nonempty credentials and
the placeholder with a unique, random signing secret. For example, generate one
with `openssl rand -hex 32` in a private session and put it directly in the JSON
without recording or sharing it. Do not echo secrets or pass them as command
arguments. Keep the listener on loopback behind an HTTPS proxy.

The minimal configuration records core samples and needs no optional source.
[`deploy/config.example.json`](../deploy/config.example.json) is a catalog of
every section, not a ready-to-run configuration; the
[configuration reference](configuration.md) explains each field. Most of the
`monitoring` section can also be changed later in the dashboard's settings,
where parts you do not need can be turned off.
To run without the collector, remove the `collector` section and do not enable
the collector units.

Validate the file as root (as the collector reads it) and as the service
account, using the same systemd credential delivery as the service. The
transient unit reads the root-only file through systemd, not through directory
traversal by the service account:

```sh
/opt/server-status/server-status config check --config /etc/server-status/config.json
systemd-run --wait --pipe --collect --property=User=server-status --property=Group=server-status --property=LoadCredential=config.json:/etc/server-status/config.json /bin/sh -c 'exec /opt/server-status/server-status config check --config "$CREDENTIALS_DIRECTORY/config.json"'
systemctl daemon-reload
systemctl start server-status-collector.service
systemctl enable --now server-status-collector.timer
systemctl enable --now server-status.service
systemctl status server-status.service server-status-collector.timer
journalctl -u server-status-collector.service -n 20 --no-pager
```

## Ownership

| Path | Owner and mode | Purpose |
| --- | --- | --- |
| `/etc/server-status/config.json` | root, 0600 in a 0700 directory | the only configuration file; the service receives a private copy through `LoadCredential` |
| `/var/lib/server-status/` | root:server-status, 2750 | collector output; the service group may read the snapshot and history |
| `/var/lib/server-status/state.json` | root, 0600 | collector counters, not readable by the service |
| `/var/lib/server-status/panel/` | server-status, 0700 | settings changed on the dashboard; created by the service unit |

Root must own and control the executable, the configuration and every program
listed in `collector.commands`. The service account can write only the panel
directory; the collector validates what it finds there on every run and falls
back to the file's `monitoring` section if it is not acceptable. See
[who may change what](configuration.md#who-may-change-what).

## Dashboard settings

Settings that belong to the server (modules, alerts, monitored items, check
intervals) can be changed on the dashboard when two things are true: the
configuration has a `collector.data_dir`, and the service account can write the
`panel` directory inside it. The supplied `server-status.service` creates that
directory through `StateDirectory=server-status/panel`. With another service
manager, create it yourself, owned by the service account with mode 0700, and
leave the data directory itself owned by the collector's account. Otherwise
those settings are read-only and show the configuration in force. Settings that
belong to a browser (appearance, hidden modules, Overview sections) always
work.

To keep server settings read-only, keep `/var/lib/server-status/panel`
unwritable for the service account (for example owned by root). To discard what
was changed, use "Restore defaults" in the settings or delete
`panel/settings.json`; the file's `monitoring` section applies again.

After changing `server` or `collector` in the file, validate and restart the
service. Changes to `monitoring` in the file are picked up by the collector on
its next run and by the service after a restart, except for the settings that
were changed on the dashboard. The service reads host `/proc` metrics, the
snapshot and the history; the supplied unit does not hide `/proc`. Local
process visibility still depends on host `/proc` permissions.

Configure an HTTPS reverse proxy to forward all paths to the loopback listener.
For separately hosted static assets, serve them and proxy `/api/` under the same
browser origin. `VITE_API_URL` alone does not enable cross-origin requests; the
API does not provide CORS. See the [API contract](api-contract.md) and the
[collector guide](collector.md).
