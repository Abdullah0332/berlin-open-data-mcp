import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { fixture, jsonResponse, mockFetch, TEST_CONFIG, type MockFetch } from "./helpers.js";

let client: Client | undefined;

async function connect(mock: MockFetch): Promise<Client> {
  const server = createServer({ config: TEST_CONFIG, fetch: mock.fetch });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const blocks = result.content as Array<{ type: string; text?: string }>;
  expect(blocks[0]?.type).toBe("text");
  return blocks[0]?.text ?? "";
}

afterEach(async () => {
  await client?.close();
  client = undefined;
});

describe("tool listing", () => {
  it("exposes the four tools with input schemas and read-only annotations", async () => {
    const { tools } = await (await connect(mockFetch({}))).listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "get_dataset",
      "get_departures",
      "search_datasets",
      "search_stops",
    ]);
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }
    const departures = tools.find((tool) => tool.name === "get_departures");
    expect(departures?.inputSchema.required).toEqual(["stop_id"]);
    expect(Object.keys(departures?.inputSchema.properties ?? {})).toEqual([
      "stop_id",
      "duration_minutes",
      "limit",
      "when",
      "products",
    ]);
  });
});

describe("search_datasets", () => {
  it("returns JSON text and applies the default limit and offset", async () => {
    const mock = mockFetch({
      "/api/3/action/package_search": () => jsonResponse(fixture("ckan-package-search")),
    });
    const result = await (await connect(mock)).callTool({ name: "search_datasets", arguments: { query: "fahrrad" } });

    expect(result.isError).toBeFalsy();
    const payload = JSON.parse(textOf(result)) as { total: number; datasets: Array<{ name: string }> };
    expect(payload.total).toBe(17);
    expect(payload.datasets[1]?.name).toBe("fahrradreparaturstationen-wfs-ffeaba56");
    expect(mock.calls[0]?.searchParams.get("rows")).toBe("10");
    expect(mock.calls[0]?.searchParams.get("start")).toBe("0");
  });

  it.each([
    ["an empty query", { query: "   " }],
    ["a limit above 50", { query: "x", limit: 500 }],
    ["a negative offset", { query: "x", offset: -1 }],
    ["a category with Solr syntax", { query: "x", category: "verkehr OR private:true" }],
  ])("rejects %s without calling the API", async (_label, args) => {
    const mock = mockFetch({});
    const result = await (await connect(mock)).callTool({ name: "search_datasets", arguments: args });

    expect(result.isError).toBe(true);
    expect(mock.calls).toHaveLength(0);
  });
});

describe("get_dataset", () => {
  it("returns the dataset details", async () => {
    const mock = mockFetch({
      "/api/3/action/package_show": () => jsonResponse(fixture("ckan-package-show")),
    });
    const result = await (await connect(mock)).callTool({
      name: "get_dataset",
      arguments: { id: "radrouten-und-radverkehrsanlagen--gps-tracks-fur-die-radrouten-durch-berlin" },
    });

    const payload = JSON.parse(textOf(result)) as { resources: unknown[]; license: string };
    expect(payload.resources).toHaveLength(14);
    expect(payload.license).toBe("Creative Commons Attribution");
  });

  it("returns an error result for an unknown dataset", async () => {
    const mock = mockFetch({
      "/api/3/action/package_show": () => jsonResponse(fixture("ckan-package-show-404"), 404),
    });
    const result = await (await connect(mock)).callTool({ name: "get_dataset", arguments: { id: "nope-nope" } });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('No dataset with id or name "nope-nope" was found');
  });

  it("rejects an id with characters outside the slug alphabet", async () => {
    const mock = mockFetch({});
    const result = await (await connect(mock)).callTool({ name: "get_dataset", arguments: { id: "../admin" } });

    expect(result.isError).toBe(true);
    expect(mock.calls).toHaveLength(0);
  });
});

describe("search_stops", () => {
  it("returns stops with their ids", async () => {
    const mock = mockFetch({ "/locations": () => jsonResponse(fixture("bvg-locations")) });
    const result = await (await connect(mock)).callTool({ name: "search_stops", arguments: { query: "alexanderplatz" } });

    const payload = JSON.parse(textOf(result)) as { stops: Array<{ id: string }> };
    expect(payload.stops.map((stop) => stop.id)).toEqual(["900100003", "900100024", "900100026"]);
    expect(mock.calls[0]?.searchParams.get("results")).toBe("5");
  });
});

describe("get_departures", () => {
  it("returns the departure board", async () => {
    const mock = mockFetch({
      "/stops/900100003/departures": () => jsonResponse(fixture("bvg-departures")),
    });
    const result = await (await connect(mock)).callTool({
      name: "get_departures",
      arguments: { stop_id: "900100003", limit: 3, products: ["subway", "tram"] },
    });

    const payload = JSON.parse(textOf(result)) as { returned: number; departures: Array<{ line: string }> };
    expect(payload.returned).toBe(3);
    expect(payload.departures.map((departure) => departure.line)).toEqual(["U8", "M5", "M6"]);
    expect(mock.calls[0]?.searchParams.get("duration")).toBe("20");
    expect(mock.calls[0]?.searchParams.get("bus")).toBe("false");
  });

  it.each([
    ["a stop name in place of an id", { stop_id: "Alexanderplatz" }],
    ["a window longer than 120 minutes", { stop_id: "900100003", duration_minutes: 600 }],
    ["a timestamp without an offset", { stop_id: "900100003", when: "tomorrow 8am" }],
    ["an unknown product", { stop_id: "900100003", products: ["rocket"] }],
  ])("rejects %s without calling the API", async (_label, args) => {
    const mock = mockFetch({});
    const result = await (await connect(mock)).callTool({ name: "get_departures", arguments: args });

    expect(result.isError).toBe(true);
    expect(mock.calls).toHaveLength(0);
  });

  it("returns an error result when the upstream API is down", async () => {
    const mock = mockFetch({
      "/stops/900100003/departures": () => jsonResponse({ message: "Bad Gateway" }, 502),
    });
    const result = await (await connect(mock)).callTool({ name: "get_departures", arguments: { stop_id: "900100003" } });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("BVG transport API returned HTTP 502");
  });
});
