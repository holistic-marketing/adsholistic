import "server-only";
import { createHecomAdminClient } from "@/lib/hecom/supabase.server";
import { shiftYmd } from "@/lib/hecom/gasto-date";
import { resolveTikTokFinanceAccessToken } from "@/lib/integrations/tiktok/bc-finance.server";
import { TikTokApiError, TikTokRateLimitError } from "@/lib/integrations/tiktok/http.server";
import { prioritizeAdvertisers } from "@/lib/radar/ad-daily-parse";
import {
  CONCURRENCY,
  RATE_LIMIT_PAUSE_MS,
  RESYNC_DAYS,
  syncAdvertiserDays,
} from "@/lib/radar/ad-daily-sync.server";
import { loadClientAdvertisers } from "@/lib/radar/advertisers.server";
import {
  buildOwnerAt,
  nextBackfillWindow,
  type BackfillWindow,
  type OwnerSnapshot,
} from "@/lib/radar/backfill-plan";
import { forEachUntil, loadJobRun, saveJobRun } from "@/lib/radar/job-runs.server";
import { coveredDays } from "@/lib/radar/stored-campaign-perf";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Rellena en radar_ad_daily los días de los últimos BACKFILL_DAYS que nunca se
 * sincronizaron. Pide cada hueco (hasta 15 días) en una sola consulta por cuenta.
 * Reanudable: el avance va en radar_job_runs como "ad-daily-backfill", y se publica en
 * las corridas "ad-daily" del hueco para que Profit y Real Profit vean esos días.
 */
const BACKFILL_DAYS = 30;
const MAX_RUNS_PER_WINDOW = 5;

export type AdDailyBackfillResult = {
  windows: Array<{
    startDate: string;
    endDate: string;
    status: "complete" | "partial";
    advertisersTotal: number;
    advertisersDone: number;
    rowsWritten: number;
    errors: number;
  }>;
};

async function loadCompletedRunDates(from: string, to: string): Promise<string[]> {
  const { data, error } = await createAdminClient()
    .from("radar_job_runs")
    .select("run_date")
    .eq("job", "ad-daily")
    .eq("status", "complete")
    .gte("run_date", from)
    .lte("run_date", to);
  if (error) throw new Error(`radar_job_runs: ${error.message}`);
  return (data ?? []).map((r) => String(r.run_date).slice(0, 10));
}

/** Si falla se detiene todo: sin esto, un cliente podría ver gasto del dueño anterior. */
async function loadOwnerSnapshots(since: string): Promise<OwnerSnapshot[]> {
  const hecom = createHecomAdminClient();
  const out: OwnerSnapshot[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await hecom
      .from("tiktok_spend_snapshots")
      .select("advertiser_id, stat_date, client_id")
      .gte("stat_date", since)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`tiktok_spend_snapshots: ${error.message}`);
    for (const r of data ?? []) {
      if (!r.advertiser_id || !r.client_id) continue;
      out.push({
        advertiserId: String(r.advertiser_id).trim(),
        statDate: String(r.stat_date).slice(0, 10),
        hecomClienteId: String(r.client_id),
      });
    }
    if (!data || data.length < 1000) return out;
  }
}

/** Marca las corridas del hueco sin perder las cuentas que ya tenían hechas. */
async function publishCoverage(window: BackfillWindow, done: string[], complete: boolean) {
  for (const runDate of window.runDates) {
    const previous = await loadJobRun("ad-daily", runDate);
    if (previous?.status === "complete") continue;
    const all = [...new Set([...(previous?.cursor.done ?? []), ...done])];
    await saveJobRun("ad-daily", runDate, {
      status: complete ? "complete" : "partial",
      cursor: { done: all },
      stats: { ...previous?.stats, advertisersDone: all.length, backfill: true },
    });
  }
}

export async function runAdDailyBackfill(input: {
  /** Último día que ya debería estar (ayer en Lima). */
  to: string;
  deadlineMs: number;
}): Promise<AdDailyBackfillResult> {
  const from = shiftYmd(input.to, -(BACKFILL_DAYS - 1));
  const covered = coveredDays(await loadCompletedRunDates(from, input.to), RESYNC_DAYS);
  const plan = () =>
    nextBackfillWindow({
      from,
      to: input.to,
      covered,
      resyncDays: RESYNC_DAYS,
      maxRuns: MAX_RUNS_PER_WINDOW,
    });
  const result: AdDailyBackfillResult = { windows: [] };
  let window = plan();
  if (!window) return result;

  const [{ byAdvertiser }, snapshots, { token }] = await Promise.all([
    loadClientAdvertisers(),
    // Un poco antes del rango: el inicio de un hueco se alinea a corridas completas.
    loadOwnerSnapshots(shiftYmd(from, -RESYNC_DAYS)),
    resolveTikTokFinanceAccessToken(),
  ]);
  // Sin cuentas no hay nada que afirmar: el hueco no debe quedar como completo.
  if (byAdvertiser.size === 0) throw new Error("No se cargaron cuentas de clientes.");
  const ownerAt = buildOwnerAt(snapshots, byAdvertiser);
  const spenders = new Set(snapshots.map((s) => s.advertiserId));
  const advertisers = prioritizeAdvertisers([...byAdvertiser.keys()], spenders);

  while (window && Date.now() < input.deadlineMs) {
    const current: BackfillWindow = window;
    const previous = await loadJobRun("ad-daily-backfill", current.endDate);
    const done = new Set(
      previous?.cursor.startDate === current.startDate ? (previous.cursor.done ?? []) : [],
    );
    const errors: string[] = [];
    let rowsWritten = 0;
    let failure: unknown = null;

    for (;;) {
      try {
        await forEachUntil(
          advertisers.filter((id) => !done.has(id)),
          CONCURRENCY,
          input.deadlineMs,
          async (advertiserId) => {
            try {
              rowsWritten += await syncAdvertiserDays({
                accessToken: token,
                advertiserId,
                startDate: current.startDate,
                endDate: current.endDate,
                ownerAt: (statDate) => ownerAt(advertiserId, statDate),
              });
            } catch (error) {
              // Igual que ad-daily: una cuenta que TikTok rechaza no frena al resto.
              if (error instanceof TikTokRateLimitError || !(error instanceof TikTokApiError)) throw error;
              errors.push(advertiserId);
            }
            done.add(advertiserId);
          },
        );
        break;
      } catch (error) {
        if (!(error instanceof TikTokRateLimitError)) {
          failure = error;
          break;
        }
        if (Date.now() + RATE_LIMIT_PAUSE_MS >= input.deadlineMs) break;
        await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_PAUSE_MS));
      }
    }

    const complete = advertisers.every((id) => done.has(id));
    const summary = {
      startDate: current.startDate,
      endDate: current.endDate,
      status: complete ? ("complete" as const) : ("partial" as const),
      advertisersTotal: advertisers.length,
      advertisersDone: advertisers.filter((id) => done.has(id)).length,
      rowsWritten,
      errors: errors.length,
    };
    await saveJobRun("ad-daily-backfill", current.endDate, {
      status: summary.status,
      cursor: { startDate: current.startDate, done: [...done] },
      stats: summary,
    });
    if (done.size > 0) await publishCoverage(current, [...done], complete);
    console.info("[radar] ad_daily_backfill", {
      ...summary,
      // Cuentas que gastaron y TikTok rechazó: sus días quedarían en 0.
      rejectedSpenders: errors.filter((id) => spenders.has(id)),
    });
    result.windows.push(summary);
    if (failure) throw failure;
    if (!complete) break;
    for (const day of coveredDays(current.runDates, RESYNC_DAYS)) covered.add(day);
    window = plan();
  }
  return result;
}
