# berlin-open-data-mcp

A [Model Context Protocol](https://modelcontextprotocol.io) server that gives an LLM client four read-only tools over Berlin public data:

| Tool | What it does | Upstream |
| --- | --- | --- |
| `search_datasets` | Full-text search over the Berlin open data portal, with paging and optional category and format filters | CKAN `package_search` |
| `get_dataset` | Full metadata of one dataset, including the download URLs of its resources | CKAN `package_show` |
| `search_stops` | Find public-transport stops in Berlin and Brandenburg by name | `v6.bvg.transport.rest/locations` |
| `get_departures` | Upcoming departures at a stop: planned and expected time, delay, platform, warnings | `v6.bvg.transport.rest/stops/{id}/departures` |

Neither API needs a key.

## Why

The project is an exercise in the boundary code of an MCP server: validating what the model sends, validating what the upstream API returns, and turning failures into messages the model can act on. Berlin's dataset register and the BVG departures API are public and have quite different response shapes, so they make a good pair for that.

The raw CKAN record for one dataset is around 14 kB of JSON and the raw record for five departures is around 12 kB (sizes of the recorded fixtures in `tests/fixtures/`). Most of that is of no use to a model, so each tool returns a reduced, flat shape with only the fields it declares.

## How it works

```
MCP client (Claude Desktop, Claude Code, ...)
        |  JSON-RPC over stdio
        v
src/index.ts      reads config from env, connects the stdio transport
src/server.ts     registers the 4 tools; zod input schemas; errors -> isError results
        |
        +-- src/ckan.ts   CkanClient: package_search, package_show
        +-- src/bvg.ts    BvgClient: locations, departures
                |
                v
          src/http.ts     HttpClient: timeout, status mapping, zod check of the response body
                |
                v
   datenregister.berlin.de        v6.bvg.transport.rest
```

Design decisions:

- Validation on both sides. Tool arguments are checked by the zod schemas in `src/server.ts` before any request is made. Response bodies are parsed with zod schemas in `src/ckan.ts` and `src/bvg.ts`. A changed upstream format produces an error that names the field, not an `undefined` somewhere later.
- Filter values cannot inject Solr syntax. `category` and `format` go into CKAN's `fq` parameter. They are restricted by a regex at the tool boundary and quoted again in `quoteSolr`.
- Two kinds of error. Upstream problems (404, 5xx, timeout, unexpected body) are returned as tool results with `isError: true` and a short message, so the model can pick another id or retry. Anything else is a bug in this server and is rethrown.
- `fetch` is injected. `createServer({ config, fetch })` takes the fetch function as a parameter. The tests pass a stub and never open a socket.
- Contact details are dropped. CKAN records contain maintainer names and email addresses. The response schemas do not declare those fields, so they never reach tool output.
- API host. The portal is `daten.berlin.de`, but it answered HTTP 403 to every request from a command-line client on 2026-12-19 (homepage, a dataset page and `/api/3/`), so it appears to block non-browser clients. The CKAN API is served by `datenregister.berlin.de`, which is the default here.

## How to run

Requires Node.js 20 or newer to run the built server (`engines` in `package.json`). Building and testing need Node.js 22.12 or newer, because vitest 5 does not support Node 20.

```bash
npm install
npm run build
```

The server speaks MCP over stdio, so it is started by an MCP client, not by hand. Replace the path with the absolute path of your checkout.

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "berlin-open-data": {
      "command": "node",
      "args": ["/absolute/path/to/berlin-open-data-mcp/dist/index.js"]
    }
  }
}
```

Claude Code:

```bash
claude mcp add berlin-open-data -- node /absolute/path/to/berlin-open-data-mcp/dist/index.js
```

MCP Inspector, for calling the tools by hand in a browser:

```bash
npx @modelcontextprotocol/inspector node dist/index.js
```

### Configuration

All settings are optional environment variables. `.env.example` lists them; the server reads the process environment and does not load a `.env` file by itself, so set them in the `env` block of the client config if you need them.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CKAN_BASE_URL` | `https://datenregister.berlin.de` | CKAN host |
| `BVG_BASE_URL` | `https://v6.bvg.transport.rest` | Transport API host, e.g. a self-hosted instance |
| `HTTP_TIMEOUT_MS` | `10000` | Per-request timeout (100 to 60000) |

### Tool arguments

| Tool | Arguments |
| --- | --- |
| `search_datasets` | `query` (required), `limit` 1-50 (default 10), `offset` (default 0), `category` (CKAN group name such as `verkehr`), `format` (such as `CSV`) |
| `get_dataset` | `id` (required; dataset UUID or name slug) |
| `search_stops` | `query` (required, at least 2 characters), `limit` 1-20 (default 5) |
| `get_departures` | `stop_id` (required, numeric), `duration_minutes` 1-120 (default 20), `limit` 1-50 (default 10), `when` (ISO 8601 with offset), `products` (any of `suburban`, `subway`, `tram`, `bus`, `ferry`, `express`, `regional`) |

Dataset titles and descriptions on the portal are mostly German, so German search terms find more.

## Tests

```bash
npm test          # vitest, no network
npm run typecheck # tsc --noEmit
```

The suite has 46 tests in five files:

- `tests/http.test.ts`: URL building, timeout, network failure, status mapping, non-JSON and wrong-shape bodies.
- `tests/ckan.test.ts` and `tests/bvg.test.ts`: request parameters and response mapping for each client.
- `tests/server.test.ts`: a real MCP `Client` connected to the server over the SDK's in-memory transport. It covers tool listing, defaults, rejected input and error results.
- `tests/config.test.ts`: environment parsing.

HTTP is stubbed in every test. Most stubs replay files in `tests/fixtures/`, which are real responses recorded on 2026-12-19 with `npm run fixtures` (`scripts/fetch-fixtures.mjs`). That script removes maintainer contact fields and email addresses and cuts the departures list to five rows; nothing else is changed. A few cases that the recordings do not contain (a cancelled trip, a service warning, an address in the stop search) use small hand-written payloads, and the test says so in a comment.

`.github/workflows/ci.yml` runs typecheck, tests and build on Node 22 and 24.

## Results

There is no model or benchmark here, so the results are the checks run on 2026-12-19 on macOS with Node 24.11. A second run on 2026-12-20 gave the same test, dataset and filter counts; the departures and timings differ on every run.

`npm test`:

```
 Test Files  5 passed (5)
      Tests  46 passed (46)
```

`npm run build && npm run smoke` starts the built server as a child process, connects an MCP client over stdio and calls each tool against the live APIs:

```
tools: search_datasets, get_dataset, search_stops, get_departures
ok   search_datasets {"query":"fahrrad","limit":3} (134 ms)
     17 datasets match, first: "14 Radrouten und Radverkehrsanlagen - GPS-Tracks für die Radrouten durch Berlin"
ok   get_dataset {"id":"radrouten-und-radverkehrsanlagen--gps-tracks-fur-die-radrouten-durch-berlin"} (59 ms)
     14 resources, licence: Creative Commons Attribution
ok   search_stops {"query":"Alexanderplatz","limit":3} (84 ms)
     first stop: 900100003 S+U Alexanderplatz Bhf (Berlin)
ok   get_departures {"stop_id":"900100003","duration_minutes":15,"limit":5} (82 ms)
     2026-12-19T19:45:00+01:00  M6 -> S Hackescher Markt (delay 16 min)
     2026-12-19T20:00:00+01:00  S7 -> S Potsdam Hauptbahnhof (delay 1 min)
     2026-12-19T19:55:00+01:00  M6 -> S Hackescher Markt (delay 8 min)
     2026-12-19T19:35:00+01:00  RE1 -> Brandenburg Hbf (delay 33 min)
     2026-12-19T19:59:00+01:00  100 -> Mitte, Memhardstr. (delay 15 min)
```

The timings are single calls from one machine and one run. They show that the round trip works; they are not a latency measurement. The departures are a snapshot of live data and will differ on every run.

The `category` and `format` filters were also run once against the live portal through the built server: `category: "verkehr"` narrowed the 17 matches for "fahrrad" to 2, and `format: "csv"` matched 386 datasets across the whole register, which is the sum of the portal's own facet counts for `CSV` (307) and `csv` (79) on that day.

## Not run yet

- Connecting from Claude Desktop, Claude Code or MCP Inspector. The config snippets above follow the documented format of each client, and the server was exercised over stdio by the SDK client in `scripts/smoke.mjs`, but it has not been started from any of those three hosts. Needed: the client installed, and for Claude an account.
- The GitHub Actions workflow. It has not run because the repository has not been pushed. Needed: a GitHub remote. The same three commands pass locally on Node 24.11; Node 22 is untested.
- The `portalUrl` field. Dataset results include a link of the form `https://daten.berlin.de/datensaetze/<name>`. Whether this pattern resolves was not checked, because the portal returned 403 to command-line requests. Needed: open one of the links in a browser.
- Publishing to npm or running through `npx`. `package.json` has a `bin` entry, but the package is not published. Needed: an npm account.
- Running the built server on Node 20. `package.json` allows it and the runtime dependencies (MCP SDK, zod) declare support for it, but every run so far was on Node 24.11.
- Windows and Linux. Only run on macOS.

## Limitations

- `v6.bvg.transport.rest` is a community-run wrapper around the BVG HAFAS endpoint, not an official BVG service. It has no uptime guarantee and asks clients to stay under 100 requests per minute. This server does not rate-limit, cache or retry.
- Departure delays are whatever BVG/VBB realtime reports. `delayMinutes` is `null` when there is no realtime data for a trip.
- `get_dataset` returns resource URLs but does not download or parse the files. Many Berlin datasets are WMS/WFS geo services or PDFs, which a model cannot read from a URL anyway.
- The `category` filter needs the CKAN group name (`verkehr`), not its display title ("Verkehr"). There is no tool to list the groups.
- The `query` argument of `search_datasets` is passed to CKAN's `q` parameter as typed, so Solr query syntax in it (field prefixes, `OR`, wildcards) is interpreted by the portal. The API is read-only and public, so this only changes which public datasets match. Only `category` and `format` are restricted and quoted.
- Only stdio transport. No HTTP transport, so it cannot be hosted for remote clients as is.
- The response schemas cover the fields the tools use. If CKAN or the transport API renames one of those, the tool returns a "unexpected response shape" error until the schema is updated.

## Next steps

- A `list_categories` tool (CKAN `group_list`) so the model can discover valid `category` values.
- A `preview_resource` tool that fetches the first rows of a CSV or JSON resource, with a size cap.
- A short in-memory cache for stop searches, and a retry with backoff on HTTP 429 and 503.
- Streamable HTTP transport behind an environment flag.

## Data sources and licences

- Dataset metadata: [Berlin Open Data](https://daten.berlin.de), CKAN API at `datenregister.berlin.de`. Each dataset carries its own licence, which `get_dataset` returns.
- Departures and stops: [v6.bvg.transport.rest](https://v6.bvg.transport.rest), data from BVG/VBB.
- Code: MIT, see `LICENSE`.
