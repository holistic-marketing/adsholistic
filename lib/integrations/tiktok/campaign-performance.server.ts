import "server-only";
import { serverEnv } from "@/lib/env/env.server";
import { resolveTikTokFinanceAccessToken } from "@/lib/integrations/tiktok/bc-finance.server";
import { runReportAttempts } from "@/lib/integrations/tiktok/rate-limit";

interface TikTokApiResponse<T> {
  code?: number;
  message?: string;
  data?: T;
  request_id?: string;
}

export type TikTokCampaignPerfRow = {
  advertiserId: string;
  campaignId: string;
  campaignName: string;
  spend: number;
  impressions: number;
  clicks: number;
  /** CTR en % (ej. 1.25 = 1.25%). */
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
  conversions: number | null;
  costPerConversion: number | null;
};

export type TikTokCampaignPerfBundle = {
  rows: TikTokCampaignPerfRow[];
  fetchedAt: string;
  advertisersQueried: number;
  advertisersOk: number;
  error: string | null;
};

function apiUrl(path: string): string {
  const base = serverEnv.tiktokApiBaseUrl.replace(/\/$/, "");
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function num(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]!);
    }
  }
  const n = Math.max(1, Math.min(concurrency, items.length || 1));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out;
}

async function fetchOneAdvertiserCampaignPerf(input: {
  advertiserId: string;
  accessToken: string;
  from: string;
  to: string;
}): Promise<TikTokCampaignPerfRow[]> {
  const base = ["spend", "impressions", "clicks", "ctr", "cpc", "cpm"];
  const conversions = ["conversion", "cost_per_conversion"];
  // campaign_name va como métrica: como dimensión TikTok responde 40002.
  const attempts: string[][] = [
    ["campaign_name", ...base, ...conversions],
    [...base, ...conversions],
    base,
  ];

  return runReportAttempts({
    attempts,
    call: async (metrics) => {
      const url = new URL(apiUrl("/report/integrated/get/"));
      url.searchParams.set("advertiser_id", input.advertiserId);
      url.searchParams.set("service_type", "AUCTION");
      url.searchParams.set("report_type", "BASIC");
      url.searchParams.set("data_level", "AUCTION_CAMPAIGN");
      url.searchParams.set("dimensions", JSON.stringify(["campaign_id"]));
      url.searchParams.set("metrics", JSON.stringify(metrics));
      url.searchParams.set("start_date", input.from);
      url.searchParams.set("end_date", input.to);
      url.searchParams.set("page", "1");
      url.searchParams.set("page_size", "200");
      url.searchParams.set("order_field", "spend");
      url.searchParams.set("order_type", "DESC");

      const response = await fetch(url.toString(), {
        headers: { "Access-Token": input.accessToken },
        cache: "no-store",
      });
      const json = (await response.json()) as TikTokApiResponse<{
        list?: Array<{
          dimensions?: Record<string, unknown>;
          metrics?: Record<string, unknown>;
        }>;
      }>;
      const code = json.code ?? (response.ok ? 0 : response.status);
      return {
        ok: response.ok && code === 0,
        // Un 429 también es un límite, aunque no traiga código propio.
        code: response.status === 429 ? 40100 : code,
        message: json.message ?? "Report campaña TikTok falló.",
        data: parseCampaignList(input.advertiserId, json.data?.list ?? []),
      };
    },
  });
}

function parseCampaignList(
  advertiserId: string,
  list: Array<{
    dimensions?: Record<string, unknown>;
    metrics?: Record<string, unknown>;
  }>,
): TikTokCampaignPerfRow[] {
  const rows: TikTokCampaignPerfRow[] = [];
  for (const row of list) {
    const campaignId = String(
      row.dimensions?.campaign_id ?? row.metrics?.campaign_id ?? "",
    ).trim();
    if (!campaignId) continue;
    const spend = num(row.metrics?.spend) ?? 0;
    const impressions = num(row.metrics?.impressions) ?? 0;
    const clicks = num(row.metrics?.clicks) ?? 0;
    if (spend <= 0 && impressions <= 0 && clicks <= 0) continue;

    const name = String(
      row.metrics?.campaign_name ??
        row.dimensions?.campaign_name ??
        campaignId,
    ).trim();

    rows.push({
      advertiserId,
      campaignId,
      campaignName: name || campaignId,
      spend: round2(spend),
      impressions: Math.round(impressions),
      clicks: Math.round(clicks),
      ctr: num(row.metrics?.ctr),
      cpc: num(row.metrics?.cpc) != null ? round2(num(row.metrics?.cpc)!) : null,
      cpm: num(row.metrics?.cpm) != null ? round2(num(row.metrics?.cpm)!) : null,
      conversions: num(row.metrics?.conversion),
      costPerConversion:
        num(row.metrics?.cost_per_conversion) != null
          ? round2(num(row.metrics?.cost_per_conversion)!)
          : null,
    });
  }
  return rows;
}

/**
 * Performance BASIC a nivel campaña para varios advertisers.
 * Best-effort: errores parciales no tumban el bundle.
 * Cache en memoria del proceso · 5 min.
 */
const perfCache = new Map<
  string,
  { at: number; value: TikTokCampaignPerfBundle }
>();
const PERF_TTL_MS = 5 * 60 * 1000;

export async function fetchCampaignPerformanceForAdvertisers(input: {
  advertiserIds: string[];
  from: string;
  to: string;
  /** Cap para no saturar TikTok (default 12). */
  maxAdvertisers?: number;
  bypassCache?: boolean;
}): Promise<TikTokCampaignPerfBundle> {
  const fetchedAt = new Date().toISOString();
  const ids = [
    ...new Set(input.advertiserIds.map((id) => id.trim()).filter(Boolean)),
  ].slice(0, input.maxAdvertisers ?? 12);

  if (ids.length === 0) {
    return {
      rows: [],
      fetchedAt,
      advertisersQueried: 0,
      advertisersOk: 0,
      error: null,
    };
  }

  const cacheKey = `${ids.slice().sort().join(",")}|${input.from}|${input.to}`;
  if (!input.bypassCache) {
    const hit = perfCache.get(cacheKey);
    if (hit && Date.now() - hit.at < PERF_TTL_MS) {
      return hit.value;
    }
  }

  let token: string;
  try {
    ({ token } = await resolveTikTokFinanceAccessToken());
  } catch (error) {
    return {
      rows: [],
      fetchedAt,
      advertisersQueried: ids.length,
      advertisersOk: 0,
      error:
        error instanceof Error
          ? error.message
          : "Sin token TikTok para reportes.",
    };
  }

  const settled = await mapPool(ids, 3, async (advertiserId) => {
    try {
      const rows = await fetchOneAdvertiserCampaignPerf({
        advertiserId,
        accessToken: token,
        from: input.from,
        to: input.to,
      });
      return { ok: true as const, advertiserId, rows };
    } catch (error) {
      return {
        ok: false as const,
        advertiserId,
        error:
          error instanceof Error ? error.message : "Error report campaña",
        rows: [] as TikTokCampaignPerfRow[],
      };
    }
  });

  const rows: TikTokCampaignPerfRow[] = [];
  let advertisersOk = 0;
  const errors: string[] = [];
  for (const item of settled) {
    if (item.ok) {
      advertisersOk += 1;
      rows.push(...item.rows);
    } else if (item.error) {
      errors.push(`${item.advertiserId}: ${item.error}`);
    }
  }

  rows.sort((a, b) => b.spend - a.spend);

  const bundle: TikTokCampaignPerfBundle = {
    rows,
    fetchedAt,
    advertisersQueried: ids.length,
    advertisersOk,
    error:
      advertisersOk === 0 && errors.length > 0
        ? errors[0] ?? "Sin datos de performance TikTok."
        : null,
  };

  if (advertisersOk > 0) {
    perfCache.set(cacheKey, { at: Date.now(), value: bundle });
    if (perfCache.size > 80) {
      const oldest = [...perfCache.entries()].sort((a, b) => a[1].at - b[1].at);
      for (const [key] of oldest.slice(0, 20)) perfCache.delete(key);
    }
  }

  return bundle;
}
