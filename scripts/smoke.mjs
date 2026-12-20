// Calls every tool of the built server against the live APIs. Not in the test suite: output depends on live data.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const client = new Client({ name: "smoke-test", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath] }));

let failures = 0;

async function call(name, args) {
  const started = performance.now();
  const result = await client.callTool({ name, arguments: args });
  const ms = Math.round(performance.now() - started);
  const text = result.content[0]?.text ?? "";
  if (result.isError) {
    failures += 1;
    console.log(`FAIL ${name} ${JSON.stringify(args)} (${ms} ms): ${text}`);
    return null;
  }
  console.log(`ok   ${name} ${JSON.stringify(args)} (${ms} ms)`);
  return JSON.parse(text);
}

const { tools } = await client.listTools();
console.log(`tools: ${tools.map((tool) => tool.name).join(", ")}`);

const search = await call("search_datasets", { query: "fahrrad", limit: 3 });
if (search) {
  console.log(`     ${search.total} datasets match, first: "${search.datasets[0]?.title}"`);
  const details = await call("get_dataset", { id: search.datasets[0].name });
  if (details) console.log(`     ${details.resources.length} resources, licence: ${details.license}`);
}

const stops = await call("search_stops", { query: "Alexanderplatz", limit: 3 });
if (stops) {
  const stop = stops.stops[0];
  console.log(`     first stop: ${stop.id} ${stop.name}`);
  const board = await call("get_departures", { stop_id: stop.id, duration_minutes: 15, limit: 5 });
  for (const departure of board?.departures ?? []) {
    console.log(
      `     ${departure.plannedTime}  ${departure.line} -> ${departure.direction} (delay ${departure.delayMinutes} min)`,
    );
  }
}

await client.close();
if (failures > 0) {
  console.error(`${failures} tool call(s) failed`);
  process.exit(1);
}
