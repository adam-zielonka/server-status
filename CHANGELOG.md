# Changelog

## 7.0.2 — 2027-01-02

- **Dependency updates.** Frontend: Radix UI 1.10, TanStack Query 5.109,
  lucide-react 1.98 and typescript-eslint 8.79. The lint tooling's minimatch
  override moves to 11.0.33 for new advisories. Go dependencies are unchanged.

Configuration, data and units are unchanged from 7.0.1; this is a binary-only
update.

## 7.0.1 — 2026-12-27

- **Tunnel discovery under the collector unit.** `discover_tunnels` found no
  connector when cloudflared ran under its own account: the supplied collector
  unit cannot read the executable of another account's process, and discovery
  required it. Such a connector is now recognized by its process name and the
  program it was started as. Discovery already worked when the collector was
  run by hand as root, which hid the problem.

Configuration, data and units are unchanged from 7.0.0; this is a binary-only
update.

## 7.0.0 — 2026-12-27

The dashboard was rebuilt around **modules**: every part of it can be turned
off, and settings became an area of their own. Upgrading from 6.x replaces the
executable only; see the [migration guide](docs/migration-7.0.md).

- **Modules.** Resources, services, port checks, processes, filesystems,
  directories, databases, backup storage, network interfaces, Tailscale,
  Cloudflare Tunnels, system, tasks and software updates can each be turned off
  under Settings → Modules. *Off for everyone* stops the work itself: the
  collector skips the measurement, the API answers 404 for the module's
  endpoints, and its pages, cards and issues leave every dashboard. *Hidden on
  this device* hides it in one browser only. A page without a visible module
  leaves the navigation.
- **New settings.** Settings open as their own area with sections, a search
  over every setting and a note on whether a section applies to the server or
  to this device. A change applies at once, without a Save button; a setting
  that differs from its default can be reset on its own, and "Restore defaults"
  covers the server, the device or both. Lists of monitored items are edited in
  a dialog, with the server's messages beside the affected field.
- **Settings are stored one by one.** The configuration file's `monitoring`
  section holds the defaults; only the settings changed on the dashboard are
  saved (`<data_dir>/panel/settings.json`), so the rest keeps following the
  file. In 6.x a saved section replaced the file's section as a whole.
- **Alert thresholds.** CPU, memory and disk limits, the Tailscale key warning
  and whether software updates count as an issue are settings
  (`monitoring.alerts`). The defaults are the previous fixed values.
- **Overview made of sections.** Issues, resource tiles, history, services,
  system, tasks and the new storage, connectivity, top-process and
  software-update summaries can each be turned off per browser.
- **Appearance and behaviour per device.** Theme (system, light, dark), accent
  color, 12/24-hour time, start page and refresh interval, including manual
  refresh only.
- **New interface.** A redesigned shell with a grouped sidebar, a menu on
  narrow screens in place of the bottom bar, calmer cards and one layout for
  every page. The "Skip to content" link no longer replaces the page address.
- **Configuration format 3** adds `monitoring.modules` and `monitoring.alerts`
  and replaces `monitoring.tailscale` with the `tailscale` module. Format 2
  files are read unchanged; `config migrate` converts them.
- **API.** `GET`/`PATCH`/`DELETE /api/settings` replace `/api/config`: a
  request sets or resets single settings by path. The snapshot is schema
  version 3, with a `modules` map and `null` for the sections of modules that
  are off.

**Breaking:** `/api/config` is removed, the snapshot schema is 3 and module
endpoints can answer 404. Settings saved by the 6.x dashboard keep applying and
their file is left untouched, so the previous executable can be put back.

## 6.1.3 — 2026-12-26

- **Dependency updates.** Frontend: lucide-react 1.96, TanStack Query 5.108.9,
  Vite 8.4.6 and current test and lint tooling (Playwright 1.66.1,
  typescript-eslint 8.77). Go dependencies are unchanged.

Configuration, data and units are unchanged from 6.1.2; this is a binary-only
update.

## 6.1.2 — 2026-12-19

- **Dependency updates.** Frontend: lucide-react 1.94, Radix UI 1.9,
  TanStack Query 5.108.8, tw-animate-css 1.5, Vite 8.4.4 and current test and
  lint tooling (Playwright 1.66, typescript-eslint 8.76). Go dependencies are
  unchanged.

Configuration, data and units are unchanged from 6.1.1; this is a binary-only
update.

## 6.1.1 — 2026-12-12

- **Chart axis colors.** Resource-history axis labels keep the theme's muted
  text color with Recharts 3.11, which renders the tick color inline; without
  this, dark-theme labels fell to 3.2:1 contrast.
- **Dependency updates.** Go: go-sql-driver/mysql 1.11.0, golang-jwt 5.4.0,
  gopsutil 4.26.11, golang.org/x/mod 0.44.0 and x/sys 0.51.0. Frontend:
  Recharts 3.11, TanStack Query 5.108, lucide-react 1.88, Radix UI 1.8.4,
  Vite 8.4 and current test and lint tooling.

Configuration, data and units are unchanged from 6.1.0; this is a binary-only
update.

## 6.1.0 — 2026-12-11

- **Automatic CPU capacity.** Settings show CPU capacity as Automatic or
  Custom; Automatic uses the container's CPU limits, and clearing a custom
  value no longer looks like an empty, unexplained field.
- **Tunnel discovery.** With `monitoring.discover_tunnels`, the collector adds
  running cloudflared connectors that use a loopback `--metrics` address,
  named after their systemd unit. Tunnels without configured `hostnames` read
  their public hostnames from the connector's own `/config`, so remotely
  managed routes no longer need to be copied into the settings.

The configuration gains the optional `monitoring.discover_tunnels` field. A
6.0 executable rejects a file that contains it, so remove the field before
rolling back to 6.0; saving settings in the 6.1 panel writes it.

## 6.0.0 — 2026-12-10

Breaking: one configuration file in a new format, and snapshot schema 2. Follow
the [migration guide](docs/migration-6.0.md); `server-status config migrate`
converts 5.x files. Existing sessions stay valid.

- **Settings page.** Edit what is monitored — port checks, services,
  directories, tasks, databases, tunnels, backup stores, software checks and
  refresh intervals — from the dashboard. Port checks apply immediately, the
  rest on the collector's next run. Saved settings replace the file's
  `monitoring` section and can be discarded to return to the file.
- **Trust boundary.** Sign-in, the listener and the programs the collector may
  run stay in the root-owned file. Software checks refer to a registered
  `collector.commands` entry by name, so the Settings page cannot introduce an
  executable. The collector treats saved settings as untrusted input and falls
  back to the file, with a dashboard warning, if they are rejected.
- **One configuration file** (`version: 2`) with `server`, `collector` and
  `monitoring` sections replaces the API and collector files. Parsing is strict
  for the whole file and errors name the offending field without repeating
  values. `collector.data_dir` replaces `telemetry_file`, `snapshot_file` and
  `state_file`.
- **Lighter collector.** CPU is averaged between runs instead of sampled for
  one second on every run, so a run no longer waits and reads `/proc` once.
  Resource history is an append-only file: a run writes one short line instead
  of rewriting the full 24-hour history twice. Remote databases are checked
  every five minutes by default instead of every minute, and systemd units
  are read with one `systemctl` call per service manager instead of one per
  unit. Interrupted runs no longer leave temporary files behind.
- **Lighter API and dashboard.** The snapshot no longer carries the history and
  lists each process once; history has its own endpoint, requested only by
  pages that chart it. Snapshot and history are served from memory with `ETag`
  and gzip, so polls between collector runs transfer nothing. Embedded assets
  are served compressed.
- CPU values now describe the whole sampling interval, including bursts a point
  sample missed. The first run after installation, a reboot or a long pause
  reports CPU as unavailable rather than guessing.
- Directory sizes are recorded in history when they are measured, not copied
  into every sample.
- Removed: legacy CPU peak metadata, the ignored `external` and `agent_queue`
  options, `config check --collector`, and the background task of the sign-in
  rate limiter.
- Example configuration and all systemd units now live in `deploy/`; the
  collector guide moved to `docs/collector.md`.

## 5.1.2 — 2026-11-05

- Simplify CPU monitoring to the standard utilization percentage shared by the
  overview, resource history and alerts. Remove historical-peak scaling and
  extra CPU allocation details, including CPU set, from the dashboard.

## 5.1.1 — 2026-11-05

- Retain observed systemd task outcomes, attempt/completion dates and errors when
  systemd forgets execution timestamps after a restart or unit unloading. Keep
  interrupted attempts unknown and continue refreshing timer state and schedules.
- Preserve observed failures across `reset-failed` and report failures that occur
  before the main process starts without inventing a successful completion.

## 5.1.0 — 2026-11-05

- Link Software names to their configured npm package or GitHub repository,
  with official download pages for Node.js and Go. Links remain available when
  version checks fail and open in a new tab.
- Resolve APT links from the exact available version's repository metadata,
  including Ubuntu/Debian mirrors and known Tailscale/Cloudflare repositories.
  Unknown or ambiguous origins remain unlinked; private repository URLs are
  never copied into telemetry. APT links describe the available package source,
  not proof of the installed package's historical origin.
- Keep older snapshots compatible through optional source URLs and refresh the
  software cache once after upgrading. Version checks and history are unchanged.

## 5.0.0 — 2026-11-05

- Require a new sign-in after upgrading: JWT sessions expire after 12 hours by
  default and become invalid when the user's password or signing key changes.
  Reject empty or ambiguous accounts and invalid API configuration before startup.
- Validate consumed telemetry fields and nullable measurements consistently.
  Malformed timestamps become source errors; unavailable database sizes remain
  unavailable. Distinguish failed, disabled and stale monitoring throughout the UI,
  including service summaries and Tailscale route exposure.
- Describe backup sizes without claiming an integrity check or restore test that
  the source data does not establish.
- Support trusted absolute collector command overrides and an optional GitHub CLI
  configuration directory. Omitted GitHub configuration uses the invoking account
  and environment. Include root filesystem metrics when `/` is overlayfs.
- Add complete installation, API contract and migration guides, a minimal
  collector configuration and an unprivileged API systemd service using
  credential delivery. Document same-origin proxy requirements for static hosting.
- Add regression and synthetic Go/frontend contract checks and a repeatable
  native release smoke test with history compatibility checks. Update the
  development minimatch dependency to address GHSA-g3hv-75wg-m249.

The existing API paths and response envelope remain supported. Telemetry schema 1,
retained history and CPU peak metadata need no conversion. See the
[5.0 migration guide](docs/migration-5.0.md) before upgrading.

## 4.6.1 — 2026-11-05

- Include the retired Agent tasks/GitHub Projects and Caddy/Virtual hosts
  removals prepared for 4.6.0, retaining MySQL/MariaDB and PostgreSQL monitoring.
- Make the existing Software inventory extension generally available: permanent
  APT package rows with full Debian versions, update-row deduplication and a
  fixed `version_command: "version"` option for compatible CLIs.
- Integrate the merged Dependabot updates: gopsutil 4.26.10, purego 0.11.2,
  React Query 5.105.0, Lucide 1.66.0, Node types 26.6.6, ESLint 10.14.0 and
  typescript-eslint 8.72.1.


## 4.6.0 — unreleased preparation, 2026-11-05

- Remove Agent tasks cards and the GitHub Projects queue collector, including
  its configuration, cache, data contracts and synthetic fixtures. GitHub Actions
  job monitoring and software release checks remain available.
- Remove Caddy/Virtual hosts monitoring, the `/api/vhosts` endpoint, external
  status checker configuration and the frontend visibility build option.
- Preserve MySQL/MariaDB and PostgreSQL monitoring, scheduled jobs, backups,
  resource history and CPU peak metadata. Older configuration files remain
  loadable; removed options are ignored and no longer trigger collection.

## 4.5.0 — 2026-11-02

- Add optional MySQL/MariaDB database monitoring alongside PostgreSQL: estimated
  schema data/index usage, configured capacity, visible user connections, TLS
  status and response time in the existing Storage view.
- Require verified TLS using a CA and server name or an explicit self-signed
  certificate pin. Keep credentials in private files and expose only allowlisted
  metrics; failed measurements remain unavailable rather than reporting zero.
- Bound read-only metadata collection and transaction cleanup by one deadline.
  Preserve existing PostgreSQL configuration and snapshot compatibility.

## 4.4.0 — 2026-10-31

- Add optional read-only GitHub Project issue counts through the existing collector.
  Validate status IDs, paginate and deduplicate, retain complete results on errors,
  and expire the source independently of other telemetry.
- Show Agent tasks in Overview and Tasks with disjoint groups, exact status
  details, timestamps and a safe board link. Missing data remains unavailable;
  public demo data and screenshots are synthetic.

## 4.3.3 — 2026-10-29

- Distinguish CPU, memory and disk history with line patterns and symbols in the
  chart, legend and tooltip. Isolate a series when curves overlap, and inspect
  recorded values in a collapsible, paginated sample table with explicit gaps.
- Improve history axis and storage error text contrast in light and dark themes.
- Report an empty service monitoring configuration without claiming all services
  are healthy. Keep stale monitoring warnings and CPU calculations unchanged.

## 4.3.2 — 2026-10-29

- Keep the CPU card compact with a short relative-scale label. Show its full
  reference in an information panel available by hover, keyboard focus or tap,
  with Escape and outside-click dismissal. CPU calculations are unchanged.

## 4.3.1 — 2026-10-29

- Scale CPU capacity and CPU history against the highest observed use, with a
  durable reference, observation start date, and explicit unavailable states.
  Keep allocation-based CPU readings for resource alerts and per-process metrics.
- Update the Go module inspection dependency (`golang.org/x/mod` to 0.42.0).

## 4.3.0 — 2026-10-28

- Keep mobile navigation visible together with the header when switching views
  or scrolling, and return each new view to the top without hiding its menu.
- Show the build version with release notes in the dashboard footer and login page.
- Validate optional backup storage payloads before rendering, so malformed
  measurements produce a recoverable source error instead of breaking the dashboard.
- Add optional backup storage capacity, retained-copy and verification monitoring.
- Allow CPU capacity calibration for hidden host limits, show the configured
  scale and keep retained CPU history consistent when capacity changes.

## 4.2.0 — 2026-10-26

- Add a Software page with installed/available CLI versions, APT update
  candidates, filters and independent freshness warnings.
- Check configured npm/GitHub releases and the installed Node.js/Go series
  on a bounded, read-only schedule. Failed checks remain unknown; package
  updates are never installed automatically.

## 4.1.0 — 2026-10-23

- Prioritize monitoring issues and link them to diagnostic views; add service
  and task health filters, complete-list search and process pagination.
- Restore browser navigation and keyboard focus, improve mobile layouts and
  load the dashboard after authentication.
- Distinguish stale samples, source errors and disabled monitoring; validate
  API payloads, preserve request timeouts and provide a reload recovery view.
- Correct available disk space and align collector utilization with the API.
- Bound and cancel port/virtual-host checks; probe Caddy locally with the
  correct listener, Host and SNI, and validate external TLS and response bodies.
- Read interface addresses once and fix authentication limiting by peer IP.

## 4.0.1 — 2026-10-22

- Remove the obsolete Python collector, startup script and legacy packaging.
- Simplify the CLI and configuration to the documented explicit commands and
  JSON configuration files.
- Remove legacy session conversion and telemetry compatibility paths; use the
  current process-group data format throughout the dashboard.
- Refresh public configuration examples, documentation and CI artifacts for
  the standalone application.

## 4.0.0 — 2026-10-22

- Distribute the dashboard, REST API and optional Linux collector in one Go
  executable, with the production React frontend embedded using `go:embed`.
- Modernize the dashboard with TypeScript, shadcn/ui and responsive navigation,
  including service health, history, storage, network and scheduled tasks.
- Add `serve`, `collect`, `config check`, `config check --collector`, `version`
  and command help. Support listener overrides and API-only serving.
- Collect Linux telemetry in Go with snapshots, history, advisory locking and
  separate collector permissions.
- Group processes by systemd service or application instance, including browser
  instances. Show complete rankings, expandable members, parent/service details,
  filtering and CPU/memory sorting without a top-N limit.
- Add local Cloudflare Tunnel readiness, connection and request/error metrics.
- Add optional PostgreSQL capacity and health monitoring with read-only queries.
- Keep the synthetic public demo separate from the embedded production build.
- Add repeatable builds, version metadata and tests for CLI/static serving,
  process grouping, failure handling and privacy.
