import { z } from "zod";

const envSchema = z.object({
  CKAN_BASE_URL: z.url().default("https://datenregister.berlin.de"),
  BVG_BASE_URL: z.url().default("https://v6.bvg.transport.rest"),
  HTTP_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
});

export interface Config {
  ckanBaseUrl: string;
  bvgBaseUrl: string;
  timeoutMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // An empty string in a .env file means "not set", so fall back to the default.
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== undefined && value !== ""),
  );
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${z.prettifyError(parsed.error)}`);
  }
  return {
    ckanBaseUrl: parsed.data.CKAN_BASE_URL.replace(/\/+$/, ""),
    bvgBaseUrl: parsed.data.BVG_BASE_URL.replace(/\/+$/, ""),
    timeoutMs: parsed.data.HTTP_TIMEOUT_MS,
  };
}
