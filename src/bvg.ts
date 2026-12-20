import { z } from "zod";
import { HttpClient, UpstreamError } from "./http.js";

// v6.bvg.transport.rest is a community-run wrapper around the BVG HAFAS endpoint, not a BVG service.

export const PRODUCTS = ["suburban", "subway", "tram", "bus", "ferry", "express", "regional"] as const;
export type Product = (typeof PRODUCTS)[number];

const productsSchema = z.partialRecord(z.enum(PRODUCTS), z.boolean());

const locationSchema = z.object({
  type: z.string(),
  id: z.string().nullish(),
  name: z.string().nullish(),
  location: z.object({ latitude: z.number(), longitude: z.number() }).nullish(),
  products: productsSchema.nullish(),
});

const locationsResponseSchema = z.array(locationSchema);

const departureSchema = z.object({
  tripId: z.string(),
  // "when" is null for cancelled departures.
  when: z.string().nullable(),
  plannedWhen: z.string().nullable(),
  delay: z.number().nullish(),
  platform: z.string().nullish(),
  direction: z.string().nullish(),
  cancelled: z.boolean().optional(),
  stop: z.object({ id: z.string(), name: z.string() }).nullish(),
  line: z
    .object({
      name: z.string().nullish(),
      product: z.string().nullish(),
      operator: z.object({ name: z.string().nullish() }).nullish(),
    })
    .nullish(),
  remarks: z.array(z.object({ type: z.string().nullish(), text: z.string().nullish() })).nullish(),
});

const departuresResponseSchema = z.object({ departures: z.array(departureSchema) });

export interface Stop {
  id: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  products: Product[];
}

export interface Departure {
  line: string | null;
  product: string | null;
  direction: string | null;
  stop: string | null;
  plannedTime: string | null;
  expectedTime: string | null;
  /** Null when the API has no realtime data for this departure. */
  delayMinutes: number | null;
  platform: string | null;
  cancelled: boolean;
  operator: string | null;
  warnings: string[];
}

export interface DepartureBoard {
  stopId: string;
  windowMinutes: number;
  returned: number;
  departures: Departure[];
}

export interface DepartureParams {
  stopId: string;
  durationMinutes: number;
  limit: number;
  when?: string;
  products?: Product[];
}

export class BvgClient {
  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
  ) {}

  async searchStops(query: string, limit: number): Promise<Stop[]> {
    const locations = await this.http.getJson(
      this.baseUrl,
      "/locations",
      { query, results: limit, addresses: false, poi: false },
      locationsResponseSchema,
      "BVG transport API",
    );

    const stops: Stop[] = [];
    for (const location of locations) {
      if ((location.type !== "stop" && location.type !== "station") || !location.id) continue;
      stops.push({
        id: location.id,
        name: location.name ?? location.id,
        latitude: location.location?.latitude ?? null,
        longitude: location.location?.longitude ?? null,
        products: PRODUCTS.filter((product) => location.products?.[product] === true),
      });
    }
    return stops;
  }

  async getDepartures(params: DepartureParams): Promise<DepartureBoard> {
    const query: Record<string, string | number | boolean | undefined> = {
      duration: params.durationMinutes,
      results: params.limit,
      when: params.when,
    };
    // Every product defaults to true upstream, so a filter means switching the others off.
    if (params.products && params.products.length > 0) {
      for (const product of PRODUCTS) query[product] = params.products.includes(product);
    }

    let response: z.infer<typeof departuresResponseSchema>;
    try {
      response = await this.http.getJson(
        this.baseUrl,
        `/stops/${encodeURIComponent(params.stopId)}/departures`,
        query,
        departuresResponseSchema,
        "BVG transport API",
      );
    } catch (error) {
      if (error instanceof UpstreamError && error.kind === "not_found") {
        throw new UpstreamError(
          "not_found",
          `No stop with id "${params.stopId}" was found. Use search_stops to look up the id.`,
          404,
        );
      }
      throw error;
    }

    // The API can return more rows than requested, so the limit is applied here as well.
    const departures = response.departures.slice(0, params.limit).map(toDeparture);
    return {
      stopId: params.stopId,
      windowMinutes: params.durationMinutes,
      returned: departures.length,
      departures,
    };
  }
}

function toDeparture(raw: z.infer<typeof departureSchema>): Departure {
  const warnings = new Set<string>();
  for (const remark of raw.remarks ?? []) {
    // "hint" remarks are static service info (bicycle conveyance and the like); skip them.
    if (remark.type !== "hint" && remark.text) warnings.add(remark.text.trim());
  }
  return {
    line: raw.line?.name ?? null,
    product: raw.line?.product ?? null,
    direction: raw.direction ?? null,
    stop: raw.stop?.name ?? null,
    plannedTime: raw.plannedWhen,
    expectedTime: raw.when,
    delayMinutes: typeof raw.delay === "number" ? Math.round(raw.delay / 60) : null,
    platform: raw.platform ?? null,
    cancelled: raw.cancelled === true,
    operator: raw.line?.operator?.name ?? null,
    warnings: [...warnings],
  };
}
