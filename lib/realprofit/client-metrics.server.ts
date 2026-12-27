import "server-only";
import { getHecomClienteAdAccountsOverview } from "@/lib/hecom/ad-accounts.server";
import { shiftYmd } from "@/lib/hecom/gasto-date";
import { RESYNC_DAYS } from "@/lib/radar/ad-daily-sync.server";
import {
  campaignPerfFromAdDays,
  coveredDays,
  runCoversAdvertisers,
  type CampaignAdDayRow,
} from "@/lib/radar/stored-campaign-perf";
import { buildMetricDays, type MetricDay } from "@/lib/realprofit/sso-contract";
import { createAdminClient } from "@/lib/supabase/admin";

export type ClientMetrics = {
  currency: "USD";
  updatedAt: string | null;
  days: MetricDay[];
  /** Días del rango que aún no se sincronizan: no son 0. */
  missingDays: string[];
  campaigns: Array<{ id: string; name: string; spend: number; conversions: number | null }>;
};

/** Gasto y conversiones de TikTok del cliente, desde radar_ad_daily (no consulta TikTok). */
export async function loadClientMetrics(input: {
  hecomClienteId: string;
  from: string;
  to: string;
}): Promise<ClientMetrics | null> {
  const overview = await getHecomClienteAdAccountsOverview(input.hecomClienteId, "fast");
  if (!overview.cliente) return null;
  const advertiserIds = [
    ...new Set(overview.accounts.map((a) => a.externalAccountId?.trim() ?? "").filter(Boolean)),
  ];
  if (advertiserIds.length === 0) {
    return { currency: "USD", updatedAt: null, days: [], missingDays: [], campaigns: [] };
  }

  const admin = createAdminClient();
  const { data: runs, error: runsError } = await admin
    .from("radar_job_runs")
    .select("run_date, status, cursor")
    .eq("job", "ad-daily")
    .gte("run_date", input.from)
    .lte("run_date", shiftYmd(input.to, RESYNC_DAYS - 1));
  if (runsError) throw new Error(`radar_job_runs: ${runsError.message}`);
  const covered = coveredDays(
    (runs ?? [])
      .filter((r) =>
        runCoversAdvertisers(
          { status: String(r.status), done: (r.cursor as { done?: string[] } | null)?.done ?? [] },
          advertiserIds,
        ),
      )
      .map((r) => String(r.run_date).slice(0, 10)),
    RESYNC_DAYS,
  );

  const rows: CampaignAdDayRow[] = [];
  let updatedAt: string | null = null;
  for (let offset = 0; ; offset += 1000) {
    // Por cuenta Y por cliente: una cuenta que cambió de dueño no muestra datos del anterior.
    const { data, error } = await admin
      .from("radar_ad_daily")
      .select("advertiser_id, campaign_id, campaign_name, stat_date, spend, conversions, impressions, clicks, fetched_at")
      .eq("hecom_cliente_id", input.hecomClienteId)
      .in("advertiser_id", advertiserIds)
      .gte("stat_date", input.from)
      .lte("stat_date", input.to)
      .order("stat_date", { ascending: true })
      .order("advertiser_id", { ascending: true })
      .order("ad_id", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw new Error(`radar_ad_daily: ${error.message}`);
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      const fetchedAt = String(r.fetched_at);
      if (!updatedAt || fetchedAt > updatedAt) updatedAt = fetchedAt;
      rows.push({
        advertiserId: String(r.advertiser_id),
        campaignId: (r.campaign_id as string | null) ?? null,
        campaignName: (r.campaign_name as string | null) ?? null,
        statDate: String(r.stat_date).slice(0, 10),
        spend: Number(r.spend ?? 0),
        impressions: r.impressions == null ? null : Number(r.impressions),
        clicks: r.clicks == null ? null : Number(r.clicks),
        conversions: r.conversions == null ? null : Number(r.conversions),
      });
    }
    if (!data || data.length < 1000) break;
  }

  // Días y campañas salen de las mismas filas: los totales tienen que cuadrar.
  const usable = rows.filter((r) => covered.has(r.statDate));
  const { days, missingDays } = buildMetricDays({ from: input.from, to: input.to, covered, rows: usable });
  return {
    currency: "USD",
    updatedAt,
    days,
    missingDays,
    campaigns: campaignPerfFromAdDays(usable).map((c) => ({
      id: c.campaignId,
      name: c.campaignName,
      spend: c.spend,
      conversions: c.conversions,
    })),
  };
}
