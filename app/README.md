# Server Status App

A React + TypeScript dashboard for the [Go API](../api/README.md), built with
[shadcn/ui](https://ui.shadcn.com), Radix UI, Tailwind CSS and Lucide icons.
All product text, examples and source documentation are in English.

![Server Status dashboard with synthetic demo data](img/server-status.png)

_The screenshot shows the synthetic demo, not a connected server._

## Getting started

Requires Node.js 24+ (below 27) and pnpm 12. The exact package-manager version is
pinned in `package.json`.

```bash
pnpm install --frozen-lockfile
pnpm fake
```

Demo mode uses synthetic data only and never contacts the API. For a real backend,
run `pnpm dev`; Vite binds to loopback and proxies `/api` to `127.0.0.1:4000`.
To reach a remote backend through SSH without publishing its API port:

```bash
ssh -N -L 4000:127.0.0.1:4000 user@server.example.com
```

## Build and configuration

```bash
pnpm build
```

The output is `dist/`. For the standalone Go executable, run `./build.sh` from
the repository root after installing dependencies. It embeds the production
frontend and serves it together with `/api/*`; Node.js is only needed to build.
See the [CLI and build guide](../api/README.md). Frontend changes require rebuilding
the executable. Static hosting and the separate public demo remain supported. For a separate real
frontend, serve the assets and reverse proxy `/api/` under the same browser origin.
The API does not provide CORS; setting `VITE_API_URL` alone does not enable
cross-origin browser requests.

The dashboard footer and sign-in page show the version from the repository's
`VERSION` file and link to its release notes. The `VERSION` environment override
also applies to the frontend when building the standalone executable.

Build-time options:

| Variable        | Default | Purpose                                          |
| --------------- | ------- | ------------------------------------------------ |
| `VITE_API_URL`  | `/api/` | API base URL, including trailing slash           |
| `VITE_FAKE_API` | unset   | Set to exactly `true` to use synthetic demo data |

`VITE_*` values are public frontend configuration. Never put credentials,
private host details, tokens or real monitoring snapshots into these variables,
source files, fixtures or public demo assets. Keep real API/collector configuration
outside the checkout. See the [collector privacy guide](../docs/collector.md).

## Application structure

- `src/types.ts`: API and monitoring contracts.
- `src/lib/modules.ts`: the modules of the dashboard: which page each belongs
  to and what it needs. `src/lib/navigation.ts` derives pages and routes from
  them, so a page without a visible module leaves the navigation.
- `src/lib/preferences.ts`: settings of this browser (appearance, start page,
  refresh interval, hidden modules, Overview sections), stored sparsely in
  local storage.
- `src/lib/settings-catalog.ts`: every setting with its section, title and
  description; the settings pages and their search are built from it.
- `src/lib/settings.ts`: the data that describes each list of monitored items;
  all of them render through one editor.
- `src/lib/`: also the typed API client, formatting, health/history rules,
  session storage and synthetic demo data.
- `src/hooks/`: TanStack Query fetching with cancellation, retries, cache and
  automatic refresh; server settings with optimistic changes; preferences.
- `src/features/auth/`: sign-in, session validation and logout.
- `src/features/dashboard/`: overview sections, services, processes, storage,
  network, system, software and scheduled tasks.
- `src/features/settings/`: the settings area: rows, list editor and sections.
- `src/components/`: shared shell, cards, tables and status indicators.
- `src/components/ui/`: locally owned TypeScript shadcn/ui components from the
  official registry. Components use the shared `cn` utility and CSS theme tokens.
- `src/index.css`: Tailwind setup, light/dark themes, accent colors and
  reduced-motion defaults.

The interface uses one card/table/navigation system throughout: a sidebar on
wide screens, a menu on narrow ones, keyboard-accessible controls and a stored
appearance. The authenticated dashboard, the settings area and history charts
are loaded separately. History charts preserve recording gaps and never
synthesize missing samples. Metrics refresh every 30 seconds while the
dashboard is active, or at the interval chosen in the settings.
The snapshot carries the current resource sample; the 24-hour series comes from
`/api/history`, requested every minute and only by the views that chart it
(Overview and Storage). Both use `ETag` revalidation held in memory, so an
unchanged snapshot costs a 304 without a transfer, parse or re-render.
Issues link to diagnostic views and are prioritized by severity. Services and
tasks support search and health filters. Process rankings are paged in groups of
50; filtering still searches every recorded entry. Browser navigation restores
views and page focus. Collector loading, failures and disabled integrations have
distinct states, and stale readings are labeled. Current resource cards fall back
to basic API readings when their collector samples are old. API data is validated
before rendering; requests retain a 15-second timeout alongside cancellation.

### Modules and settings

Everything the dashboard shows belongs to a module. A module is visible when
the server has it on and this browser has not hidden it; otherwise its cards,
its issues and, when nothing else is left on a page, the page itself are not
rendered and its endpoints are not requested. The Overview is a list of
sections with the same rule plus a per-browser switch.

Settings open as their own area (`#settings/<section>`) with a sidebar of
sections and a search over every setting. A change is applied at once: server
settings are sent to `PATCH /api/settings` one request at a time with an
optimistic update that is rolled back if the server rejects it, and its
messages are shown beside the affected setting. A setting that differs from its
default offers "Reset to default"; "Restore defaults" covers the server, this
browser or both. Each section states whether it applies to this server or this
device. Sign-in, the listener and the programs the collector may run are shown
read-only; they are managed in the root-owned configuration file. In demo mode,
server settings stay in the browser tab.

JWT login persists only the username and token, never passwords. Corrupted or
blocked browser storage is handled. Logout and HTTP 401 clear
session state and the query cache. An optional collector failure does not hide
basic API metrics, and disabled collectors have explicit empty states.

## Validation

```bash
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm test:coverage
pnpm exec playwright install chromium
pnpm test:e2e
pnpm build
```

`pnpm test` runs once; use `pnpm test:watch` during development. Vitest and Testing
Library cover login/logout, expired sessions, network failures, API validation, navigation, filtering/sorting, disabled collectors,
theme switching, browser history, actionable issues, pagination, source recovery, task freshness, chart gaps, formatting and synthetic-only demo
requests, conditional requests, modules, preferences and every kind of setting. Test fixtures contain example data only.

`node scripts/validate-telemetry.mjs <file> [telemetry|history|settings]` checks a
JSON file against the dashboard's runtime validator and prints only `PASS` or
`FAIL`; the repository's contract check feeds it collector-generated fixtures.

Playwright checks every page and settings section in Chromium at phone,
small-phone, landscape and desktop sizes. It verifies that navigation stays in
reach after view changes and scrolling, avoids page-wide horizontal overflow,
and exercises browser history, deep links, keyboard focus, appearance
persistence, sign-out, version links, turning modules and Overview sections off,
editing monitored items, searching settings and restoring defaults. CI installs Chromium and runs these checks against the synthetic demo.

Use `pnpm format` to apply Prettier. Add or update shadcn components using
`pnpm dlx shadcn@latest add <component>`; review generated changes and keep imports
pointing to `@/lib/utils` for class composition.

## License

MIT. shadcn/ui component source is also MIT licensed; see `THIRD_PARTY_NOTICES.md`.
