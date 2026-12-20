import { z } from "zod";
import { HttpClient, UpstreamError } from "./http.js";

// Only the fields the tools return are declared; zod drops the rest, including maintainer contact details.

const nullableString = z.string().nullish();

const resourceSchema = z.object({
  id: z.string(),
  name: nullableString,
  description: nullableString,
  format: nullableString,
  url: nullableString,
});

const packageSchema = z.object({
  id: z.string(),
  name: z.string(),
  title: nullableString,
  notes: nullableString,
  author: nullableString,
  license_title: nullableString,
  license_url: nullableString,
  url: nullableString,
  date_released: nullableString,
  date_updated: nullableString,
  metadata_modified: nullableString,
  temporal_coverage_from: nullableString,
  temporal_coverage_to: nullableString,
  geographical_coverage: nullableString,
  organization: z.object({ title: nullableString }).nullish(),
  groups: z.array(z.object({ name: z.string(), title: nullableString })).default([]),
  tags: z.array(z.object({ name: z.string() })).default([]),
  resources: z.array(resourceSchema).default([]),
});

type CkanPackage = z.infer<typeof packageSchema>;

const searchResponseSchema = z.object({
  success: z.literal(true),
  result: z.object({ count: z.number(), results: z.array(packageSchema) }),
});

const showResponseSchema = z.object({ success: z.literal(true), result: packageSchema });

export interface DatasetSummary {
  id: string;
  name: string;
  title: string;
  organization: string | null;
  /** Short description in search results, full text in dataset details. */
  description: string;
  categories: string[];
  formats: string[];
  license: string | null;
  lastModified: string | null;
  portalUrl: string;
}

export interface DatasetResource {
  name: string;
  format: string | null;
  url: string | null;
}

export interface DatasetDetails extends DatasetSummary {
  author: string | null;
  licenseUrl: string | null;
  sourceUrl: string | null;
  released: string | null;
  temporalCoverage: { from: string | null; to: string | null };
  geographicalCoverage: string | null;
  tags: string[];
  resources: DatasetResource[];
}

export interface DatasetSearchResult {
  total: number;
  offset: number;
  returned: number;
  datasets: DatasetSummary[];
}

export interface DatasetSearchParams {
  query: string;
  limit: number;
  offset: number;
  category?: string;
  format?: string;
}

const SUMMARY_DESCRIPTION_LIMIT = 300;

export class CkanClient {
  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
  ) {}

  async searchDatasets(params: DatasetSearchParams): Promise<DatasetSearchResult> {
    const filters: string[] = [];
    if (params.category) filters.push(`groups:${quoteSolr(params.category)}`);
    if (params.format) {
      // res_format is case-sensitive and the portal holds both "CSV" and "csv", so match either.
      const variants = new Set([params.format, params.format.toUpperCase(), params.format.toLowerCase()]);
      filters.push(`res_format:(${[...variants].map(quoteSolr).join(" OR ")})`);
    }

    const response = await this.http.getJson(
      this.baseUrl,
      "/api/3/action/package_search",
      {
        q: params.query,
        rows: params.limit,
        start: params.offset,
        fq: filters.length > 0 ? filters.join(" AND ") : undefined,
      },
      searchResponseSchema,
      "Berlin open data portal",
    );

    const datasets = response.result.results.map((pkg) => this.toSummary(pkg));
    return { total: response.result.count, offset: params.offset, returned: datasets.length, datasets };
  }

  async getDataset(idOrName: string): Promise<DatasetDetails> {
    let response: z.infer<typeof showResponseSchema>;
    try {
      response = await this.http.getJson(
        this.baseUrl,
        "/api/3/action/package_show",
        { id: idOrName },
        showResponseSchema,
        "Berlin open data portal",
      );
    } catch (error) {
      if (error instanceof UpstreamError && error.kind === "not_found") {
        throw new UpstreamError("not_found", `No dataset with id or name "${idOrName}" was found`, 404);
      }
      throw error;
    }

    const pkg = response.result;
    return {
      ...this.toSummary(pkg),
      description: clean(pkg.notes),
      author: emptyToNull(pkg.author),
      licenseUrl: emptyToNull(pkg.license_url),
      sourceUrl: emptyToNull(pkg.url),
      released: emptyToNull(pkg.date_released),
      temporalCoverage: {
        from: emptyToNull(pkg.temporal_coverage_from),
        to: emptyToNull(pkg.temporal_coverage_to),
      },
      geographicalCoverage: emptyToNull(pkg.geographical_coverage),
      tags: pkg.tags.map((tag) => tag.name),
      resources: pkg.resources.map((resource) => ({
        // The Berlin portal often leaves "name" empty and puts the label in "description".
        name: clean(resource.name) || clean(resource.description) || resource.id,
        format: emptyToNull(resource.format)?.toUpperCase() ?? null,
        url: emptyToNull(resource.url),
      })),
    };
  }

  private toSummary(pkg: CkanPackage): DatasetSummary {
    const formats = new Set<string>();
    for (const resource of pkg.resources) {
      const format = emptyToNull(resource.format);
      if (format) formats.add(format.toUpperCase());
    }
    return {
      id: pkg.id,
      name: pkg.name,
      title: clean(pkg.title) || pkg.name,
      description: truncate(clean(pkg.notes), SUMMARY_DESCRIPTION_LIMIT),
      organization: emptyToNull(pkg.organization?.title),
      categories: pkg.groups.map((group) => clean(group.title) || group.name),
      formats: [...formats].sort(),
      license: emptyToNull(pkg.license_title),
      lastModified: emptyToNull(pkg.date_updated) ?? emptyToNull(pkg.metadata_modified),
      // This URL pattern is not verified, see README.
      portalUrl: `https://daten.berlin.de/datensaetze/${pkg.name}`,
    };
  }
}

/** Quotes a value for a Solr filter query so user input cannot add its own operators. */
export function quoteSolr(value: string): string {
  return `"${value.replace(/(["\\])/g, "\\$1")}"`;
}

function clean(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function emptyToNull(value: string | null | undefined): string | null {
  const cleaned = clean(value);
  return cleaned === "" ? null : cleaned;
}

function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 3).trimEnd()}...`;
}
