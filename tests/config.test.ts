import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("uses the public endpoints when nothing is set", () => {
    expect(loadConfig({})).toEqual({
      ckanBaseUrl: "https://datenregister.berlin.de",
      bvgBaseUrl: "https://v6.bvg.transport.rest",
      timeoutMs: 10_000,
    });
  });

  it("applies overrides and strips trailing slashes", () => {
    const config = loadConfig({ CKAN_BASE_URL: "http://localhost:5000/", HTTP_TIMEOUT_MS: "2500" });
    expect(config.ckanBaseUrl).toBe("http://localhost:5000");
    expect(config.timeoutMs).toBe(2500);
  });

  it("treats empty strings as unset", () => {
    expect(loadConfig({ BVG_BASE_URL: "", HTTP_TIMEOUT_MS: "" }).timeoutMs).toBe(10_000);
  });

  it("rejects a base URL that is not a URL", () => {
    expect(() => loadConfig({ CKAN_BASE_URL: "not a url" })).toThrow(/Invalid configuration/);
  });

  it("rejects a timeout outside the allowed range", () => {
    expect(() => loadConfig({ HTTP_TIMEOUT_MS: "5" })).toThrow(/Invalid configuration/);
  });
});
