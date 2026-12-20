import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildUrl, HttpClient, UpstreamError, type FetchLike } from "../src/http.js";
import { jsonResponse } from "./helpers.js";

const schema = z.object({ ok: z.boolean() });

function client(fetch: FetchLike, timeoutMs = 1000): HttpClient {
  return new HttpClient({ fetch, timeoutMs, userAgent: "test-agent/1.0" });
}

async function failure(fetch: FetchLike, timeoutMs?: number): Promise<UpstreamError> {
  const error = await client(fetch, timeoutMs)
    .getJson("https://api.test", "/thing", {}, schema, "Test API")
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(UpstreamError);
  return error as UpstreamError;
}

describe("buildUrl", () => {
  it("encodes query values and skips undefined ones", () => {
    const url = buildUrl("https://api.test", "/search", { q: "Straße & Platz", rows: 5, fq: undefined, poi: false });
    expect(url).toBe("https://api.test/search?q=Stra%C3%9Fe+%26+Platz&rows=5&poi=false");
  });
});

describe("HttpClient.getJson", () => {
  it("returns the parsed body and sends the JSON and user-agent headers", async () => {
    let seen: RequestInit | undefined;
    const result = await client(async (_url, init) => {
      seen = init;
      return jsonResponse({ ok: true, extra: "ignored" });
    }).getJson("https://api.test", "/thing", {}, schema, "Test API");

    expect(result).toEqual({ ok: true });
    expect(seen?.headers).toEqual({ accept: "application/json", "user-agent": "test-agent/1.0" });
  });

  it("maps 404 to not_found", async () => {
    const error = await failure(async () => jsonResponse({}, 404));
    expect(error.kind).toBe("not_found");
    expect(error.status).toBe(404);
  });

  it("maps other error statuses to http and names the status", async () => {
    const error = await failure(async () => jsonResponse({}, 503));
    expect(error.kind).toBe("http");
    expect(error.message).toBe("Test API returned HTTP 503");
  });

  it("maps a rejected fetch to network", async () => {
    const error = await failure(async () => {
      throw new TypeError("fetch failed");
    });
    expect(error.kind).toBe("network");
    expect(error.message).toContain("fetch failed");
  });

  it("aborts a request that takes longer than the timeout", async () => {
    // Resolves only when the abort signal fires, like a server that never answers.
    const hanging: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const error = await failure(hanging, 20);
    expect(error.kind).toBe("timeout");
    expect(error.message).toBe("Test API did not answer within 20 ms");
  });

  it("maps a non-JSON body to bad_response", async () => {
    const error = await failure(async () => new Response("<html>maintenance</html>", { status: 200 }));
    expect(error.kind).toBe("bad_response");
  });

  it("maps a body of the wrong shape to bad_response and names the field", async () => {
    const error = await failure(async () => jsonResponse({ ok: "yes" }));
    expect(error.kind).toBe("bad_response");
    expect(error.message).toContain("ok:");
  });
});
