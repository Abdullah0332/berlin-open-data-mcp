import { describe, expect, it } from "vitest";
import { BvgClient } from "../src/bvg.js";
import { HttpClient, UpstreamError } from "../src/http.js";
import { fixture, jsonResponse, mockFetch, TEST_CONFIG, type MockFetch } from "./helpers.js";

const DEPARTURES_PATH = "/stops/900100003/departures";

function clientFor(mock: MockFetch): BvgClient {
  const http = new HttpClient({ fetch: mock.fetch, timeoutMs: 1000, userAgent: "test" });
  return new BvgClient(http, TEST_CONFIG.bvgBaseUrl);
}

describe("BvgClient.searchStops", () => {
  it("maps a recorded locations response to stops", async () => {
    const mock = mockFetch({ "/locations": () => jsonResponse(fixture("bvg-locations")) });

    const stops = await clientFor(mock).searchStops("alexanderplatz", 3);

    expect(stops).toHaveLength(3);
    expect(stops[0]).toEqual({
      id: "900100003",
      name: "S+U Alexanderplatz Bhf (Berlin)",
      latitude: 52.521508,
      longitude: 13.411267,
      products: ["suburban", "subway", "tram", "bus", "regional"],
    });
    const params = mock.calls[0]?.searchParams;
    expect(params?.get("query")).toBe("alexanderplatz");
    expect(params?.get("results")).toBe("3");
    expect(params?.get("addresses")).toBe("false");
    expect(params?.get("poi")).toBe("false");
  });

  it("drops entries that are not stops", async () => {
    // Hand-written payload: the API returns addresses as type "location" without an id.
    const mock = mockFetch({
      "/locations": () =>
        jsonResponse([
          { type: "location", id: null, name: "Alexanderstr. 1", latitude: 52.5, longitude: 13.4 },
          { type: "stop", id: "900100003", name: "S+U Alexanderplatz Bhf (Berlin)" },
        ]),
    });

    const stops = await clientFor(mock).searchStops("alex", 5);

    expect(stops.map((stop) => stop.id)).toEqual(["900100003"]);
    expect(stops[0]).toMatchObject({ latitude: null, longitude: null, products: [] });
  });
});

describe("BvgClient.getDepartures", () => {
  it("maps a recorded departures response", async () => {
    const mock = mockFetch({ [DEPARTURES_PATH]: () => jsonResponse(fixture("bvg-departures")) });

    const board = await clientFor(mock).getDepartures({ stopId: "900100003", durationMinutes: 20, limit: 5 });

    expect(board).toMatchObject({ stopId: "900100003", windowMinutes: 20, returned: 5 });
    expect(board.departures[0]).toEqual({
      line: "U8",
      product: "subway",
      direction: "Wittenau",
      stop: "S+U Alexanderplatz Bhf (Berlin)",
      plannedTime: "2026-12-19T19:58:00+01:00",
      expectedTime: "2026-12-19T19:59:00+01:00",
      delayMinutes: 1,
      platform: "2 (U8)",
      cancelled: false,
      operator: "Berliner Verkehrsbetriebe",
      warnings: [],
    });
    expect(board.departures[2]).toMatchObject({ line: "M6", delayMinutes: 16 });
  });

  it("applies the limit when the API returns more rows than requested", async () => {
    const mock = mockFetch({ [DEPARTURES_PATH]: () => jsonResponse(fixture("bvg-departures")) });
    const board = await clientFor(mock).getDepartures({ stopId: "900100003", durationMinutes: 20, limit: 2 });
    expect(board.returned).toBe(2);
    expect(board.departures).toHaveLength(2);
  });

  it("sends window, limit and time, and no product flags by default", async () => {
    const mock = mockFetch({ [DEPARTURES_PATH]: () => jsonResponse({ departures: [] }) });

    await clientFor(mock).getDepartures({
      stopId: "900100003",
      durationMinutes: 30,
      limit: 7,
      when: "2026-01-15T08:00:00+01:00",
    });

    const params = mock.calls[0]?.searchParams;
    expect(params?.get("duration")).toBe("30");
    expect(params?.get("results")).toBe("7");
    expect(params?.get("when")).toBe("2026-01-15T08:00:00+01:00");
    expect(params?.has("bus")).toBe(false);
  });

  it("switches off every product that is not in the filter", async () => {
    const mock = mockFetch({ [DEPARTURES_PATH]: () => jsonResponse({ departures: [] }) });

    await clientFor(mock).getDepartures({
      stopId: "900100003",
      durationMinutes: 10,
      limit: 5,
      products: ["subway", "tram"],
    });

    const params = mock.calls[0]?.searchParams;
    expect(params?.get("subway")).toBe("true");
    expect(params?.get("tram")).toBe("true");
    for (const product of ["suburban", "bus", "ferry", "express", "regional"]) {
      expect(params?.get(product)).toBe("false");
    }
  });

  it("reports cancellations, missing realtime data and warnings", async () => {
    // Hand-written payload: the recording contains no cancelled trip and no warning.
    const mock = mockFetch({
      [DEPARTURES_PATH]: () =>
        jsonResponse({
          departures: [
            {
              tripId: "t1",
              when: null,
              plannedWhen: "2026-01-15T08:05:00+01:00",
              delay: null,
              cancelled: true,
              direction: "Pankow",
              line: { name: "U2", product: "subway" },
              remarks: [
                { type: "hint", text: "Bicycle conveyance" },
                { type: "warning", text: " Construction work between A and B " },
                { type: "warning", text: "Construction work between A and B" },
              ],
            },
          ],
        }),
    });

    const board = await clientFor(mock).getDepartures({ stopId: "900100003", durationMinutes: 10, limit: 5 });

    expect(board.departures[0]).toEqual({
      line: "U2",
      product: "subway",
      direction: "Pankow",
      stop: null,
      plannedTime: "2026-01-15T08:05:00+01:00",
      expectedTime: null,
      delayMinutes: null,
      platform: null,
      cancelled: true,
      operator: null,
      warnings: ["Construction work between A and B"],
    });
  });

  it("turns the recorded 404 into a not_found error that points to search_stops", async () => {
    const mock = mockFetch({
      "/stops/900999999/departures": () => jsonResponse(fixture("bvg-departures-404"), 404),
    });

    const error = await clientFor(mock)
      .getDepartures({ stopId: "900999999", durationMinutes: 10, limit: 5 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UpstreamError);
    expect((error as UpstreamError).message).toContain('No stop with id "900999999"');
    expect((error as UpstreamError).message).toContain("search_stops");
  });
});
