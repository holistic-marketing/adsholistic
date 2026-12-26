/** Mapa BM Hecom → BC ID TikTok (compartido server + client). */
export const HECOM_BM_BUCKET_TO_BC: Record<string, string> = {
  "200": "7575005779271614480",
  "30": "7564426417577148433",
  "10": "7652451146933698576",
  /** Bm Enterprise 300.0 USD · AGENCY · cash NON_SHARED (como BM200). */
  "300": "7680955666005196801",
};

/** BC ID TikTok → bm_bucket Hecom ("10" | "30" | "200" | "300"). */
export function resolveBmBucketFromBcId(
  bcId: string | null | undefined,
): string | null {
  const id = String(bcId ?? "").trim();
  if (!id) return null;
  for (const [bucket, mapped] of Object.entries(HECOM_BM_BUCKET_TO_BC)) {
    if (mapped === id) return bucket;
  }
  return null;
}

/** BMs ocultos en UI (Cuentas ads / Pagos) por cliente Hecom — ops. */
const HIDDEN_BM_BUCKETS_BY_CLIENTE: Record<string, readonly string[]> = {
  // Abel Mogollon — 2026-09-23: solo BM300; BM30/10 confunden (viejas).
  "673ac838-ce18-4074-a7a7-63407c72c80a": ["30", "10"],
};

/** True si esa cuenta BM no debe listarse al cliente en Holistic. */
export function isHecomBmBucketHiddenForCliente(
  hecomClienteId: string | null | undefined,
  bmBucket: string | null | undefined,
): boolean {
  const id = String(hecomClienteId ?? "").trim();
  const bucket = String(bmBucket ?? "").trim();
  if (!id || !bucket) return false;
  const hidden = HIDDEN_BM_BUCKETS_BY_CLIENTE[id];
  return Boolean(hidden?.includes(bucket));
}

/** Cuentas ocultas en UI por cliente Hecom (advertiser_id) — ops. No toca saldos ni TikTok. */
const HIDDEN_ADVERTISERS_BY_CLIENTE: Record<string, readonly string[]> = {
  // Jair Santiago Arquinigo — 2026-12-27: solo ve sus cuentas "Agen 1".
  "c3ff2542-c90d-411e-9483-5bcf3afb5b19": [
    "7675775927112138760", // 13
    "7667304279987896340", // 200
    "7663329128477179911", // 202
    "7663326268934471687", // 203
    "7694858464812023826", // 204
    "7694858142110515220", // 205
    "7711757147616362504", // 206
    "7711757169917689874", // 207 (Agencia)
    "7695785980703506453", // 300
    "7695786517083766805", // 301
    "7695787143034912788", // 302
  ],
};

/** True si esa cuenta no debe listarse al cliente, por su BM o por su ID. */
export function isHecomAccountHiddenForCliente(
  hecomClienteId: string | null | undefined,
  account: { advertiserId?: string | null; bmBucket?: string | null },
): boolean {
  if (isHecomBmBucketHiddenForCliente(hecomClienteId, account.bmBucket)) return true;
  const advertiserId = String(account.advertiserId ?? "").trim();
  if (!advertiserId) return false;
  return Boolean(
    HIDDEN_ADVERTISERS_BY_CLIENTE[String(hecomClienteId ?? "").trim()]?.includes(advertiserId),
  );
}

/** BMs donde Holistic puede Asignar (cash BM200/300 o presupuesto crédito BM10/30). */
export const SYSTEM_ALLOCATABLE_BM_BUCKETS = ["10", "30", "200", "300"] as const;

/** @deprecated Prefer SYSTEM_ALLOCATABLE_BM_BUCKETS — BM 200 = cash transfer. */
export const SYSTEM_ALLOCATABLE_BM_BUCKET = "200";

export function parseBmBucketFromLabel(
  bmLabel: string | null | undefined,
): string | null {
  const raw = String(bmLabel ?? "").trim();
  if (!raw) return null;
  const labeled = raw.match(/\bBM\s*(\d{1,3})\b/i);
  if (labeled) return labeled[1];
  if (/^\d{1,3}$/.test(raw)) return raw;
  return null;
}

/** Cuentas BM 10 / 30 / 200 / 300 se pueden asignar desde Holistic. */
export function isSystemAllocatableBmLabel(
  bmLabel: string | null | undefined,
): boolean {
  const bucket = parseBmBucketFromLabel(bmLabel);
  return (
    bucket != null &&
    (SYSTEM_ALLOCATABLE_BM_BUCKETS as readonly string[]).includes(bucket)
  );
}

/** BM 10/30: crédito SHARED → Asignar sube presupuesto (no cash transfer). */
export function isSharedCreditBmBucket(
  bmBucket: string | null | undefined,
): boolean {
  const b = String(bmBucket ?? "").trim();
  return b === "10" || b === "30";
}

/** BM 200 / 300: cash NON_SHARED → Asignar = /bc/transfer/. */
export function isCashTransferBmBucket(
  bmBucket: string | null | undefined,
): boolean {
  const b = String(bmBucket ?? "").trim();
  return b === "200" || b === "300";
}

/** Etiquetas cortas de BM para UI (Cuentas ads, Pagos). */
export function formatBmBucketLabel(
  bmBucket: string | null | undefined,
  bcId?: string | null,
): string | null {
  const bucket = String(bmBucket ?? "").trim();
  if (bucket && /^\d{1,3}$/.test(bucket)) return `BM ${bucket}`;
  const fromBc = resolveBmBucketFromBcId(bcId);
  if (fromBc) return `BM ${fromBc}`;
  return null;
}
