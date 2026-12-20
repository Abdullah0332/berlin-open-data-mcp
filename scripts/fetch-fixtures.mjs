// Records the upstream responses the tests replay. Maintainer contact details are removed.
// Departures are live data: after a re-run, update the tests that assert on specific rows.
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const CKAN = process.env.CKAN_BASE_URL ?? "https://datenregister.berlin.de";
const BVG = process.env.BVG_BASE_URL ?? "https://v6.bvg.transport.rest";
const OUT_DIR = fileURLToPath(new URL("../tests/fixtures/", import.meta.url));
const CONTACT_KEYS = new Set(["author_email", "maintainer_email", "maintainer", "username", "creator_user_id"]);
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;

async function getJson(url) {
  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "berlin-open-data-mcp-fixtures/0.1" },
    signal: AbortSignal.timeout(20_000),
  });
  return { status: response.status, body: await response.json() };
}

function stripContacts(value) {
  if (Array.isArray(value)) return value.map(stripContacts);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !CONTACT_KEYS.has(key))
        .map(([key, inner]) => [key, stripContacts(inner)]),
    );
  }
  if (typeof value === "string") return value.replace(EMAIL_PATTERN, "[removed]");
  return value;
}

async function save(name, data) {
  const file = `${OUT_DIR}${name}.json`;
  const text = `${JSON.stringify(data, null, 2)}\n`;
  await writeFile(file, text);
  console.log(`${name}.json  ${(text.length / 1024).toFixed(1)} kB`);
}

await mkdir(OUT_DIR, { recursive: true });

const search = await getJson(`${CKAN}/api/3/action/package_search?q=fahrrad&rows=2`);
await save("ckan-package-search", stripContacts(search.body));

const firstName = search.body.result.results[0].name;
const show = await getJson(`${CKAN}/api/3/action/package_show?id=${encodeURIComponent(firstName)}`);
await save("ckan-package-show", stripContacts(show.body));

const missing = await getJson(`${CKAN}/api/3/action/package_show?id=this-dataset-does-not-exist`);
await save("ckan-package-show-404", missing.body);

const locations = await getJson(`${BVG}/locations?query=alexanderplatz&results=3&addresses=false&poi=false`);
await save("bvg-locations", locations.body);

const departures = await getJson(`${BVG}/stops/900100003/departures?duration=20&results=5`);
await save("bvg-departures", { ...departures.body, departures: departures.body.departures.slice(0, 5) });

const unknownStop = await getJson(`${BVG}/stops/900999999/departures?duration=10`);
// The error body echoes upstream request ids; only the stable fields are kept.
const { message, code, isHafasError } = unknownStop.body;
await save("bvg-departures-404", { message, code, isHafasError });
console.log(`unknown stop status: ${unknownStop.status}, missing dataset status: ${missing.status}`);
