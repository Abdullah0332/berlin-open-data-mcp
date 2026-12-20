import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { BvgClient, PRODUCTS } from "./bvg.js";
import { CkanClient } from "./ckan.js";
import type { Config } from "./config.js";
import { HttpClient, UpstreamError, type FetchLike } from "./http.js";

export const SERVER_NAME = "berlin-open-data-mcp";
export const SERVER_VERSION = "0.1.0";

export interface ServerOptions {
  config: Config;
  fetch?: FetchLike;
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

/** Builds the MCP server and registers the four tools. It does not connect a transport. */
export function createServer(options: ServerOptions): McpServer {
  const http = new HttpClient({
    fetch: options.fetch,
    timeoutMs: options.config.timeoutMs,
    userAgent: `${SERVER_NAME}/${SERVER_VERSION}`,
  });
  const ckan = new CkanClient(http, options.config.ckanBaseUrl);
  const bvg = new BvgClient(http, options.config.bvgBaseUrl);

  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    "search_datasets",
    {
      title: "Search Berlin open datasets",
      description:
        "Full-text search over the Berlin open data portal (daten.berlin.de). Most dataset " +
        "titles and descriptions are German, so German search terms find more. Returns a page " +
        "of dataset summaries; pass an id or name to get_dataset for the download links.",
      inputSchema: {
        query: z.string().trim().min(1).max(200).describe("Search terms, e.g. 'Fahrrad' or 'Luftqualität'"),
        limit: z.number().int().min(1).max(50).default(10).describe("Page size (1-50)"),
        offset: z.number().int().min(0).default(0).describe("Number of results to skip, for paging"),
        category: z
          .string()
          .trim()
          .regex(/^[a-z0-9_-]+$/, "category is a lowercase CKAN group name such as 'verkehr'")
          .optional()
          .describe("CKAN group name to filter by, e.g. 'verkehr', 'umwelt', 'geo'"),
        format: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9 .+-]{1,20}$/, "format is a short file format name such as 'CSV'")
          .optional()
          .describe("Only datasets that have a resource in this format, e.g. 'CSV', 'JSON', 'WFS'"),
      },
      annotations: READ_ONLY,
    },
    (args) => run(() => ckan.searchDatasets(args)),
  );

  server.registerTool(
    "get_dataset",
    {
      title: "Get Berlin dataset details",
      description:
        "Returns the full metadata of one dataset on the Berlin open data portal: description, " +
        "publisher, licence, coverage, tags and the list of downloadable resources with their URLs.",
      inputSchema: {
        id: z
          .string()
          .trim()
          .min(2)
          .max(200)
          .regex(/^[A-Za-z0-9_-]+$/, "id is a dataset UUID or name slug as returned by search_datasets")
          .describe("Dataset id (UUID) or name (slug) from search_datasets"),
      },
      annotations: READ_ONLY,
    },
    (args) => run(() => ckan.getDataset(args.id)),
  );

  server.registerTool(
    "search_stops",
    {
      title: "Search public-transport stops",
      description:
        "Finds stops and stations in Berlin and Brandenburg by name. Returns the stop ids that get_departures needs.",
      inputSchema: {
        query: z.string().trim().min(2).max(100).describe("Stop name or part of it, e.g. 'Alexanderplatz'"),
        limit: z.number().int().min(1).max(20).default(5).describe("Maximum number of stops (1-20)"),
      },
      annotations: READ_ONLY,
    },
    (args) => run(async () => ({ stops: await bvg.searchStops(args.query, args.limit) })),
  );

  server.registerTool(
    "get_departures",
    {
      title: "Get departures at a stop",
      description:
        "Returns upcoming departures at a Berlin/Brandenburg stop with planned time, expected time, " +
        "delay in minutes, platform and service warnings. Realtime data comes from BVG/VBB.",
      inputSchema: {
        stop_id: z
          .string()
          .trim()
          .regex(/^\d{6,12}$/, "stop_id is a numeric id such as 900100003; use search_stops to find it")
          .describe("Numeric stop id from search_stops, e.g. 900100003 for S+U Alexanderplatz"),
        duration_minutes: z
          .number()
          .int()
          .min(1)
          .max(120)
          .default(20)
          .describe("Length of the time window to look at, in minutes (1-120)"),
        limit: z.number().int().min(1).max(50).default(10).describe("Maximum number of departures (1-50)"),
        when: z.iso
          .datetime({ offset: true })
          .optional()
          .describe("Start of the window as ISO 8601 with offset, e.g. 2026-01-15T08:00:00+01:00. Defaults to now."),
        products: z
          .array(z.enum(PRODUCTS))
          .min(1)
          .optional()
          .describe("Only these transport products. All products if omitted."),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      run(() =>
        bvg.getDepartures({
          stopId: args.stop_id,
          durationMinutes: args.duration_minutes,
          limit: args.limit,
          when: args.when,
          products: args.products,
        }),
      ),
  );

  return server;
}

/** Upstream failures become isError results the model can read; anything else is a bug and is rethrown. */
async function run(body: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const data = await body();
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  } catch (error) {
    if (error instanceof UpstreamError) {
      return { isError: true, content: [{ type: "text", text: error.message }] };
    }
    throw error;
  }
}
