import { describe, expect, it } from "vitest";
import { CkanClient, quoteSolr } from "../src/ckan.js";
import { HttpClient, UpstreamError } from "../src/http.js";
import { fixture, jsonResponse, mockFetch, TEST_CONFIG, type MockFetch } from "./helpers.js";

function clientFor(mock: MockFetch): CkanClient {
  const http = new HttpClient({ fetch: mock.fetch, timeoutMs: 1000, userAgent: "test" });
  return new CkanClient(http, TEST_CONFIG.ckanBaseUrl);
}

describe("CkanClient.searchDatasets", () => {
  it("maps a recorded package_search response to dataset summaries", async () => {
    const mock = mockFetch({
      "/api/3/action/package_search": () => jsonResponse(fixture("ckan-package-search")),
    });

    const result = await clientFor(mock).searchDatasets({ query: "fahrrad", limit: 2, offset: 0 });

    expect(result.total).toBe(17);
    expect(result.returned).toBe(2);
    expect(result.datasets[0]).toMatchObject({
      id: "f420d4bf-3c67-4dd1-8f5f-d342712ab01e",
      name: "radrouten-und-radverkehrsanlagen--gps-tracks-fur-die-radrouten-durch-berlin",
      title: "14 Radrouten und Radverkehrsanlagen - GPS-Tracks für die Radrouten durch Berlin",
      organization: "Senatsverwaltung für Umwelt, Mobilität, Verbraucher- und Klimaschutz",
      categories: ["Geographie und Stadtplanung"],
      formats: ["GPX"],
      license: "Creative Commons Attribution",
      portalUrl:
        "https://daten.berlin.de/datensaetze/radrouten-und-radverkehrsanlagen--gps-tracks-fur-die-radrouten-durch-berlin",
    });
    expect(result.datasets[1]?.lastModified).toBe("2026-06-30");
    expect(result.datasets[0]?.lastModified).toBe("2020-09-09T15:06:42.305683");
  });

  it("shortens long descriptions and collapses line breaks", async () => {
    const mock = mockFetch({
      "/api/3/action/package_search": () => jsonResponse(fixture("ckan-package-search")),
    });
    const { datasets } = await clientFor(mock).searchDatasets({ query: "fahrrad", limit: 2, offset: 0 });

    const description = datasets[0]?.description ?? "";
    expect(description.length).toBeLessThanOrEqual(300);
    expect(description.endsWith("...")).toBe(true);
    expect(description).not.toMatch(/[\r\n]/);
  });

  it("sends paging and filters as CKAN query parameters", async () => {
    const mock = mockFetch({
      "/api/3/action/package_search": () =>
        jsonResponse({ success: true, result: { count: 0, results: [] } }),
    });

    await clientFor(mock).searchDatasets({ query: "luft", limit: 5, offset: 10, category: "umwelt", format: "CSV" });

    const params = mock.calls[0]?.searchParams;
    expect(params?.get("q")).toBe("luft");
    expect(params?.get("rows")).toBe("5");
    expect(params?.get("start")).toBe("10");
    expect(params?.get("fq")).toBe('groups:"umwelt" AND res_format:("CSV" OR "csv")');
  });

  it("omits fq when no filter is given", async () => {
    const mock = mockFetch({
      "/api/3/action/package_search": () =>
        jsonResponse({ success: true, result: { count: 0, results: [] } }),
    });
    await clientFor(mock).searchDatasets({ query: "luft", limit: 5, offset: 0 });
    expect(mock.calls[0]?.searchParams.has("fq")).toBe(false);
  });

  it("rejects a response where success is false", async () => {
    const mock = mockFetch({
      "/api/3/action/package_search": () => jsonResponse({ success: false, error: { message: "boom" } }),
    });
    await expect(clientFor(mock).searchDatasets({ query: "x", limit: 1, offset: 0 })).rejects.toMatchObject({
      kind: "bad_response",
    });
  });
});

describe("CkanClient.getDataset", () => {
  it("maps a recorded package_show response to dataset details", async () => {
    const mock = mockFetch({
      "/api/3/action/package_show": () => jsonResponse(fixture("ckan-package-show")),
    });

    const dataset = await clientFor(mock).getDataset("f420d4bf-3c67-4dd1-8f5f-d342712ab01e");

    expect(mock.calls[0]?.searchParams.get("id")).toBe("f420d4bf-3c67-4dd1-8f5f-d342712ab01e");
    expect(dataset.released).toBe("2010-09-01");
    expect(dataset.geographicalCoverage).toBe("Berlin");
    expect(dataset.licenseUrl).toBe("https://opendefinition.org/licenses/cc-by/");
    expect(dataset.tags).toContain("radrouten");
    expect(dataset.description.length).toBeGreaterThan(300);
    expect(dataset.resources).toHaveLength(14);
    expect(dataset.resources[0]).toEqual({
      name: "Wannseeroute | de",
      format: "GPX",
      url: "https://www.berlin.de/sen/uvk/_assets/verkehr/verkehrsplanung/radverkehr/radrouten/wannseeroute_rr1.gpx",
    });
  });

  it("does not pass contact fields of the raw record through", async () => {
    const raw = fixture("ckan-package-show") as { result: Record<string, unknown> };
    raw.result["maintainer_email"] = "someone@example.org";
    raw.result["username"] = "Some Person";
    const mock = mockFetch({ "/api/3/action/package_show": () => jsonResponse(raw) });

    const text = JSON.stringify(await clientFor(mock).getDataset("abc"));

    expect(text).not.toContain("someone@example.org");
    expect(text).not.toContain("Some Person");
  });

  it("turns the recorded 404 into a not_found error that names the id", async () => {
    const mock = mockFetch({
      "/api/3/action/package_show": () => jsonResponse(fixture("ckan-package-show-404"), 404),
    });

    const error = await clientFor(mock)
      .getDataset("this-dataset-does-not-exist")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UpstreamError);
    expect((error as UpstreamError).kind).toBe("not_found");
    expect((error as UpstreamError).message).toBe(
      'No dataset with id or name "this-dataset-does-not-exist" was found',
    );
  });
});

describe("quoteSolr", () => {
  it("wraps the value in quotes and escapes quotes and backslashes", () => {
    expect(quoteSolr("verkehr")).toBe('"verkehr"');
    expect(quoteSolr('a" OR private:"true')).toBe('"a\\" OR private:\\"true"');
    expect(quoteSolr("a\\b")).toBe('"a\\\\b"');
  });
});
