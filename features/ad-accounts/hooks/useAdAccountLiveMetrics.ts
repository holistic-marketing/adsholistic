"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { apiClient } from "@/lib/api/api-client.client";

export type AdAccountLiveMetricsClient = {
  advertiserId: string;
  accountName: string;
  bmBucket: string | null;
  balanceUsd: number | null;
  /** Incluye el crédito de TikTok. */
  displayBalanceUsd?: number | null;
  spendTodayUsd: number | null;
  fetchedAt: string;
  error?: string;
  /** true cuando el valor viene del poll anterior porque TikTok no respondió. */
  stale?: boolean;
  paymentPortfolioType?: string | null;
  budgetMode?: string | null;
  budgetUsd?: number | null;
  budgetCostUsd?: number | null;
  showBudgetLimit?: boolean;
  isUnlimitedBudget?: boolean;
};

/** Saldo que se puede sacar o transferir: cash + crédito (el crédito regresa a la BM). */
export function movableBalanceUsd(
  metric: Pick<AdAccountLiveMetricsClient, "balanceUsd" | "displayBalanceUsd"> | undefined,
): number | null | undefined {
  return metric?.displayBalanceUsd ?? metric?.balanceUsd;
}

const POLL_MS = 45_000;

type LiveMetricsApiPayload = {
  ok: boolean;
  accounts: AdAccountLiveMetricsClient[];
  updatedAt: string;
  tiktokConfigured: boolean;
};

/** Deduplica polls concurrentes de varios componentes en la misma página. */
let sharedInFlight: Promise<LiveMetricsApiPayload> | null = null;
let sharedInFlightFresh = false;

async function fetchLiveMetricsPayload(
  fresh: boolean,
): Promise<LiveMetricsApiPayload> {
  if (sharedInFlight && (!fresh || sharedInFlightFresh)) {
    return sharedInFlight;
  }

  const path = fresh
    ? "/api/ad-accounts/live-metrics?fresh=1"
    : "/api/ad-accounts/live-metrics";

  const promise = apiClient<LiveMetricsApiPayload>(path).finally(() => {
    if (sharedInFlight === promise) {
      sharedInFlight = null;
      sharedInFlightFresh = false;
    }
  });

  sharedInFlight = promise;
  sharedInFlightFresh = fresh;
  return promise;
}

function mergeLiveMetrics(
  prev: Record<string, AdAccountLiveMetricsClient>,
  accounts: AdAccountLiveMetricsClient[],
  staleFallback: string,
): Record<string, AdAccountLiveMetricsClient> {
  const next: Record<string, AdAccountLiveMetricsClient> = { ...prev };

  for (const row of accounts) {
    const prior = prev[row.advertiserId];
    const balanceMissing = row.balanceUsd == null;
    const keepPriorBalance =
      balanceMissing && prior?.balanceUsd != null && Number.isFinite(prior.balanceUsd);

    if (keepPriorBalance && prior) {
      next[row.advertiserId] = {
        ...row,
        balanceUsd: prior.balanceUsd,
        paymentPortfolioType:
          row.paymentPortfolioType ?? prior.paymentPortfolioType,
        budgetMode: row.budgetMode ?? prior.budgetMode,
        budgetUsd: row.budgetUsd ?? prior.budgetUsd,
        budgetCostUsd: row.budgetCostUsd ?? prior.budgetCostUsd,
        showBudgetLimit: row.showBudgetLimit ?? prior.showBudgetLimit,
        isUnlimitedBudget: row.isUnlimitedBudget ?? prior.isUnlimitedBudget,
        spendTodayUsd:
          row.spendTodayUsd != null ? row.spendTodayUsd : prior.spendTodayUsd,
        stale: true,
        error: row.error ?? staleFallback,
      };
      continue;
    }

    next[row.advertiserId] = { ...row, stale: false };
  }

  return next;
}

export type LiveMetricsRefreshOpts = {
  /** Ignora el poll en curso / encola otra pasada al terminar. */
  force?: boolean;
  /** Espera antes de pegarle a TikTok (budget tarda 1–2s en reflejarse). */
  delayMs?: number;
};

export function useAdAccountLiveMetrics(enabled = true) {
  const t = useTranslations("adAccounts.live");
  const [metricsByAdvertiser, setMetricsByAdvertiser] = useState<
    Record<string, AdAccountLiveMetricsClient>
  >({});
  const [loading, setLoading] = useState(enabled);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const pendingForce = useRef(false);
  // Reintento forzado sin que `refresh` se referencie a sí mismo dentro de su useCallback.
  const refreshRef = useRef<((opts?: LiveMetricsRefreshOpts) => Promise<void>) | null>(null);

  const refresh = useCallback(
    async (opts?: LiveMetricsRefreshOpts) => {
      if (!enabled) return;

      if (opts?.delayMs && opts.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
      }

      if (inFlight.current) {
        if (opts?.force) pendingForce.current = true;
        return;
      }

      inFlight.current = true;
      setError(null);
      try {
        const data = await fetchLiveMetricsPayload(Boolean(opts?.force));
        setMetricsByAdvertiser((prev) =>
          mergeLiveMetrics(prev, data.accounts ?? [], t("staleFallback")),
        );
        setLastUpdatedAt(data.updatedAt ?? new Date().toISOString());
      } catch (err) {
        setError(
          err instanceof Error ? err.message : t("refreshError"),
        );
      } finally {
        setLoading(false);
        inFlight.current = false;
        if (pendingForce.current) {
          pendingForce.current = false;
          void refreshRef.current?.({ force: true });
        }
      }
    },
    [enabled, t],
  );

  useEffect(() => {
    refreshRef.current = refresh;
  });

  /** Tras Asignar / Transferir / Recuperar: refresco inmediato + uno diferido. */
  const refreshAfterFundingChange = useCallback(async () => {
    await refresh({ force: true });
    await refresh({ force: true, delayMs: 1500 });
  }, [refresh]);

  useEffect(() => {
    if (!enabled) return;
    // Primera pasada del polling: refresh() marca error=null y luego hace fetch.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial polling triggers async fetch
    void refresh();
    // Con la pestaña oculta no se consulta (cada llamada cuesta en Vercel y en la API de TikTok);
    // al volver a verla se actualiza de inmediato.
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void refresh();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, refresh]);

  return {
    metricsByAdvertiser,
    loading,
    lastUpdatedAt,
    error,
    refresh,
    refreshAfterFundingChange,
    pollSeconds: POLL_MS / 1000,
  };
}
