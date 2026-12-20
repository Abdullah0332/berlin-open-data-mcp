import { readFileSync } from "node:fs";
import type { Config } from "../src/config.js";
import type { FetchLike } from "../src/http.js";

export const TEST_CONFIG: Config = {
  ckanBaseUrl: "https://ckan.test",
  bvgBaseUrl: "https://bvg.test",
  timeoutMs: 1000,
};

export function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export interface MockFetch {
  fetch: FetchLike;
  calls: URL[];
}

/** Answers from a table of pathname to response; any other path throws, so no test reaches the network. */
export function mockFetch(routes: Record<string, () => Response | Promise<Response>>): MockFetch {
  const calls: URL[] = [];
  const fetch: FetchLike = async (input) => {
    const url = new URL(input);
    calls.push(url);
    const handler = routes[url.pathname];
    if (!handler) throw new Error(`mockFetch: no route for ${url.pathname}`);
    return handler();
  };
  return { fetch, calls };
}
