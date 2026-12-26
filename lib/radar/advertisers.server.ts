import "server-only";
import { createHecomAdminClient } from "@/lib/hecom/supabase.server";
import { createAdminClient } from "@/lib/supabase/admin";
import { mapAdvertisersToClientes } from "@/lib/radar/ad-daily-parse";

/**
 * Anunciantes TikTok de clientes Ads Holistic → cliente Hecom.
 * Misma fuente que el sync de gasto (ad_accounts.metadata.hecom_cliente_id).
 */
export async function loadClientAdvertisers(): Promise<{
  byAdvertiser: Map<string, string>;
  conflicts: string[];
}> {
  const admin = createAdminClient();
  const rows: Array<{ advertiserId: string | null; hecomClienteId: string | null }> = [];

  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin
      .from("ad_accounts")
      .select(
        "external_account_id, hecom_cliente_id:metadata->>hecom_cliente_id, hecom_cliente_id_alt:metadata->>hecomClienteId",
      )
      .eq("platform", "tiktok")
      .not("external_account_id", "is", null)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`ad_accounts: ${error.message}`);
    for (const row of (data ?? []) as Array<Record<string, unknown>>) {
      rows.push({
        advertiserId: (row.external_account_id as string | null) ?? null,
        hecomClienteId:
          (row.hecom_cliente_id as string | null) ?? (row.hecom_cliente_id_alt as string | null) ?? null,
      });
    }
    if (!data || data.length < 1000) break;
  }

  return mapAdvertisersToClientes(rows);
}

/**
 * Cuentas con gasto desde `since` según Hecom (todas, o solo `ids`). Solo sirve
 * para ordenar: si la lectura falla devuelve lo que alcanzó y se sigue sin prioridad.
 */
export async function loadRecentlyActiveAdvertisers(since: string, ids?: string[]): Promise<Set<string>> {
  const active = new Set<string>();
  try {
    const hecom = createHecomAdminClient();
    for (let from = 0; ; from += 1000) {
      let query = hecom
        .from("tiktok_spend_snapshots")
        .select("advertiser_id")
        .gte("stat_date", since)
        .gt("spend", 0);
      if (ids) query = query.in("advertiser_id", ids);
      const { data, error } = await query.order("id", { ascending: true }).range(from, from + 999);
      if (error) throw new Error(error.message);
      for (const row of data ?? []) active.add(String(row.advertiser_id ?? "").trim());
      if (!data || data.length < 1000) break;
    }
  } catch (error) {
    console.warn("[radar] active_advertisers_failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  return active;
}
