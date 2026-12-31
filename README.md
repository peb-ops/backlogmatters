# BacklogMatters

Local-first backlog management for small teams: plan the work in a ranked backlog, then run it on Scrum or Kanban boards.

- **Structure:** projects, each with epics and stories, tasks and bugs.
- **Prioritization:** drag-to-rank, plus a suggested order from MoSCoW (Must, Should, Could, Won't), urgency (which rises as a due date
  approaches) and T-shirt size. Nobody types numbers; sizes stand for points underneath.
- **Priority map:** drag items on a priority-by-size grid to see quick wins and big bets.
- **Planning:** drag items into releases or sprints with capacity against estimated points, and a warning when must-haves exceed 60% of capacity.
- **Dependencies:** blocked-by links, with warnings when rank or release order contradicts them.
- **Grooming health:** flags unestimated, stale, duplicate and incomplete items.
- **Boards:** see below.
- **Search:** find items in all your projects by word, item key, label, status or assignee.
- **Import / export:** CSV (including Jira and Trello column names, assignee and labels) and a full-fidelity JSON file with
  statuses, boards, labels, comments and history. Both keep tasks in their stories; in CSV, the `Story` column holds the story's key.
- **Webhooks:** tell another program about changes in a project; see below.
- **Backup:** download the whole database as one file, from the Projects page (or the administration page when accounts are on).
- **Accounts (optional, off by default):** administrator, manager and viewer roles, per-project sharing, and an administration page.

## Boards

The **Board** page runs the work the backlog plans.

- **Workflow:** each project has its own statuses (Settings → Workflow), each in a to-do, in-progress or done category.
- **Scrum and Kanban boards:** several per project. Columns map to one or more statuses, with optional WIP limits. Dragging a
  card changes its status; the card order is the backlog rank.
- **Stories column:** always first, showing how many tasks of each story are done. The other columns hold tasks and bugs.
- **Sprints:** a Scrum board shows the active sprint (a release you start), with Start sprint, Complete sprint (unfinished items
  move to the next planned release or the backlog) and a burndown chart. Completed sprints keep their burndown on the Plan page.
- **Kanban:** Board options → Clear done hides finished cards from that board; they stay in the backlog.
- **Filters and rows:** a saved filter per board (type, epic, assignee, label, MoSCoW), quick filters (search, only mine,
  only bugs), and rows that arrange themselves:
  each story has its tasks beside it, grouped per epic if the project has epics. Rows fold; finished work starts folded.
- **Collaboration:** assignees, labels, comments, and an activity history on every item.

## Quick start

Double-click `BacklogMatters.bat`. It sets up whatever is missing and then starts the app at http://localhost:4780:

1. Uses the Node.js on this PC if it is version 22 or newer; otherwise downloads a private copy into `.runtime/` (checksum verified, nothing installed system-wide).
2. Installs dependencies on the first run, and again if the Node version changes.
3. Builds the app if there is no build yet.

After changing the code, run `BacklogMatters.bat rebuild`.

## Run with Docker

Requires Docker Desktop (or Docker Engine with Compose).

```
docker compose up -d            # http://localhost:4780
docker compose up -d --build    # after changing or updating the code
docker compose down             # stop; the data is kept
docker compose logs -f app      # follow the log
```

The log has one line per API request: time, method, path, status, duration and, with sign-in on, the username. It leaves out search words,
file names, tokens and everything that is sent or returned. Docker keeps the last 30 MB, until the container is replaced by an update.

On Windows, the PowerShell scripts in `CI/` do these jobs with extra checks:

| Script | What it does |
| --- | --- |
| `CI/Start-DockerApp.ps1` | Starts the app and waits until it answers |
| `CI/Stop-DockerApp.ps1` | Stops the app; the data is kept |
| `CI/Backup-DockerData.ps1` | Saves a checked backup in `data/backups/` |
| `CI/Update-DockerApp.ps1` | Builds this version, backs up, tries it on a copy of the data, then replaces the running app and removes old images |
| `CI/Remove-OldDockerImages.ps1` | Removes this app's unused images, except the one before the current one |

There is no sign-in, so `compose.yaml` publishes the port to this PC only. Keep the `127.0.0.1` in it: without it, anyone on your
network could open and change your data. If port 4780 is taken, set `BM_PUBLISH_PORT` to another one.

Data lives in the Docker volume `backlogmatters_data`. `docker compose down -v` deletes it.

Docker and `BacklogMatters.bat` keep separate databases, so pick one. To bring existing data from `data/` into Docker, close the app,
then run this once, before the first `docker compose up`:

```
docker compose run --rm --build -v ./data:/from:ro app sh -c "test ! -e /data/backlogmatters.db && cp /from/backlogmatters.db /data/"
```

It leaves `data/` untouched, and fails without changing anything if Docker already has a database.

## Develop

Requires Node 22 or newer on 64-bit Windows.

```
npm install
npm run dev        # API on :4780, web client with hot reload on http://localhost:5173
npm test           # server logic and API tests
CI/Test-All.ps1    # PowerShell: every check, including the browser steps and tests/cases (needs Docker running)
npm run test:ui    # builds, then clicks through every screen in Edge or Chrome (set BM_BROWSER to use another browser)
npm run typecheck
```

## Run a production build

```
npm run build
npm start          # http://localhost:4780
```

## Package for people without Node

```
npm run package
```

This writes `release/BacklogMatters-<version>.zip`. It contains the app, its own copy of Node and two launchers, so the recipient
only unzips it and double-clicks **Start BacklogMatters**. The first run downloads `node.exe` from nodejs.org (checksum verified)
and caches it in `.cache/`.

## API

Scripts and other programs can use `http://localhost:4780/api/v1`: projects, items, comments, attachments, epics, releases, statuses,
labels and dependencies. Fields in v1 responses are not renamed or removed. Other paths under `/api` belong to the app itself and can change.

`docs/openapi.json` describes every request and response. Tools such as Postman can open it.

- Requests that change something need the header `X-Requested-With: bm`.
- With sign-in on, create an access token on your account page (click your name) and send it as `Authorization: Bearer <token>`.
  It has the same project permissions as you, or only reads if you made it read-only. Changing your password stops all your tokens.
- `GET /projects/:id/items` is paged: `limit` (1 to 200, default 50) and `offset`. The response has `items` in rank order and `total`.
- `GET /search` finds items in every project you can see, paged the same way. `q` takes words, which must all match, or an item key.
  `label`, `status` and `assignee` take a whole name. For example: `/search?q=checkout&status=Ready%20to%20start`.

`docs/api-guide.md` has PowerShell examples, from creating a project to running a sprint.

## Webhooks

A project can call one address when something changes. Set it under Settings → Webhook, which also shows the signing secret and the
latest deliveries. With sign-in on, only administrators see it, because it makes the server call addresses on its own network.

Each event is a `POST` with a JSON body: `type`, `timestamp` and `data`. `data` has the project key in `project`, and:

| `type` | Also in `data` |
| --- | --- |
| `item.created`, `item.updated`, `item.deleted` | `item` |
| `comment.added` | `item`, `comment` |
| `sprint.started`, `sprint.completed` | `sprint` |

- Requests are signed as described at [standardwebhooks.com](https://www.standardwebhooks.com), which has libraries to check them:
  headers `webhook-id`, `webhook-timestamp` and `webhook-signature`.
- Answer with a 2xx status within 10 seconds. Anything else, including a redirect, is tried again after 1, 5, 30 and 120 minutes.
- An event can arrive twice or out of order. A repeat has the same `webhook-id`.
- Imports send no events. Finished deliveries are kept for 7 days.
- When BacklogMatters runs in Docker, `localhost` is the container itself. Use `http://host.docker.internal:<port>` for a program on
  the same PC.

## AI assistants (MCP)

`dist/mcp.cjs` is an MCP server that lets an AI assistant plan and track work in all your projects: read boards and items, search,
create projects, epics, sprints and items, put tasks in stories and see their progress, move and rank items, run sprints, and comment.
It cannot delete anything.

Set it up once per PC. Run `npm install` and `npm run build` in this folder, then add this to the assistant's MCP settings, with the
real path:

```json
{
  "mcpServers": {
    "backlogmatters": { "command": "node", "args": ["C:/path/to/backlogmatters/dist/mcp.cjs"] }
  }
}
```

BacklogMatters itself must be running, in Docker or not. If it is not at `http://127.0.0.1:4780`, set its address in the environment
variable `BM_URL`.

With sign-in on, the MCP server also needs an access token. Create one on your account page, with "Read and write" access if the
assistant should change things, and set it as `BM_TOKEN`. The assistant then works as you, in the projects you can open:

```json
"backlogmatters": {
  "command": "node",
  "args": ["C:/path/to/backlogmatters/dist/mcp.cjs"],
  "env": { "BM_URL": "https://backlog.example.com", "BM_TOKEN": "bm_..." }
}
```

Anyone who can read that file can use the token, so keep it out of shared folders and git. Leave `BM_TOKEN` out when sign-in is off.

## Layout

| Path | Contents |
| --- | --- |
| `shared/` | Types and pure logic (score, grooming checks, dependency cycles) used by server and client |
| `server/src/store.ts` | The only module that talks to the database |
| `server/src/routes/` | HTTP API |
| `server/src/mcp.ts` | MCP server for AI assistants; uses the HTTP API |
| `client/src/` | React web client |
| `docs/api-guide.md` | PowerShell examples for the public API; a test runs them |
| `docs/openapi.json` | Description of the public API; a test fails when a route is missing from it |
| `packaging/` | Launchers and the end-user README copied into the zip |

## Configuration

Set through environment variables.

| Variable | Default | Purpose |
| --- | --- | --- |
| `BM_HOST` | `127.0.0.1` | Address to listen on. The default accepts connections from this PC only. |
| `BM_PORT` | `4780` | Port |
| `BM_DATA_DIR` | `./data` | Folder holding `backlogmatters.db` |
| `BM_FILES_LIMIT_MB` | `2048` | How much all attached files together can take, in MB. They are in the database, so also in every backup. |
| `BM_ACCOUNTS` | unset | Feature flag. Set to `1` to turn on sign-in, user management, per-project sharing and the administration page. |
| `BM_TRUST_PROXY` | unset | Set to `1` behind a reverse proxy that terminates HTTPS |
| `BM_OPEN_BROWSER` | unset | Set to `1` to open the browser on start |
| `BM_LOCAL_CONTAINER` | unset | Set by `compose.yaml` only. Allows listening beyond `localhost` without sign-in, because Docker limits the port to this PC. |

### The accounts flag

With `BM_ACCOUNTS` unset the app is single-user: there is no sign-in, everything runs as a built-in "Local user", and the sign-in,
administration and sharing endpoints return 404. In this mode the server only answers requests addressed to `localhost` and refuses
to start on any other `BM_HOST`, except in the local Docker setup (`BM_LOCAL_CONTAINER`).

Setting `BM_ACCOUNTS=1` later keeps all existing projects. The first visit asks for an administrator account; projects created
before then belong to "Local user" and can be reassigned on the Administration page.

With sign-in on, a bell shows when someone assigns you an item or comments on one you created, are assigned to or commented on.

## Running as a service for a whole company

The same server works as a shared service: set `BM_ACCOUNTS=1` and `BM_HOST=0.0.0.0`, put it behind a reverse proxy with HTTPS, and
set `BM_TRUST_PROXY=1` so session cookies are marked secure. Do not expose it over plain HTTP.

With Docker, `compose.company.yaml` sets all of this and keeps its own data volume:

```
docker compose -f compose.company.yaml up -d --build
docker compose -f compose.company.yaml exec app node dist/server.cjs --reset-admin   # forgotten administrator password
```

It listens on `127.0.0.1:4780` of the host, for a reverse proxy on the same machine. Open it and create the administrator account
before making the proxy reachable, because the first visitor is asked to set it up.

Known limits before relying on it company-wide:

- Storage is a single SQLite file. All database access is in `server/src/store.ts`, which is the place to swap in a server database.
- Sign-in is username and password only; there is no single sign-on.
- The login attempt limiter is held in memory, so it only works with a single server process.
