import type { z } from "zod";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type UpstreamErrorKind = "not_found" | "http" | "timeout" | "network" | "bad_response";

/** An error from an upstream API, with a message that is safe to show to the MCP client. */
export class UpstreamError extends Error {
  constructor(
    readonly kind: UpstreamErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "UpstreamError";
  }
}

export interface HttpClientOptions {
  fetch?: FetchLike;
  timeoutMs: number;
  userAgent: string;
}

type QueryValue = string | number | boolean | undefined;

/** JSON client that adds a timeout, maps failures to UpstreamError and validates the body with zod. */
export class HttpClient {
  private readonly fetchImpl: FetchLike;

  constructor(private readonly options: HttpClientOptions) {
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  }

  async getJson<T>(
    baseUrl: string,
    path: string,
    query: Record<string, QueryValue>,
    schema: z.ZodType<T>,
    service: string,
  ): Promise<T> {
    const url = buildUrl(baseUrl, path, query);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { accept: "application/json", "user-agent": this.options.userAgent },
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        throw new UpstreamError("timeout", `${service} did not answer within ${this.options.timeoutMs} ms`);
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new UpstreamError("network", `Could not reach ${service}: ${reason}`);
    }

    if (response.status === 404) {
      throw new UpstreamError("not_found", `${service} returned 404 Not Found`, 404);
    }
    if (!response.ok) {
      throw new UpstreamError("http", `${service} returned HTTP ${response.status}`, response.status);
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new UpstreamError("bad_response", `${service} returned a body that is not JSON`);
    }

    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const where = first ? `${first.path.join(".") || "(root)"}: ${first.message}` : "unknown issue";
      throw new UpstreamError("bad_response", `${service} returned an unexpected response shape (${where})`);
    }
    return parsed.data;
  }
}

export function buildUrl(baseUrl: string, path: string, query: Record<string, QueryValue>): string {
  const url = new URL(baseUrl + path);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}
