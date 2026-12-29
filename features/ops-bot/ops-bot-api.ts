export type ClienteHit = { id: string; name: string };

export type ClienteInfo = {
  id: string;
  name: string;
  hasWallet: boolean;
  walletCents: number;
  blocked: boolean;
  accounts: Array<{
    advertiserId: string;
    name: string;
    bmBucket: string | null;
    disabled: boolean;
    blocked: boolean;
    balanceCents: number;
  }>;
};

export async function callBot<T>(body: Record<string, unknown>, file?: File | null): Promise<T> {
  let init: RequestInit;
  if (file) {
    const form = new FormData();
    form.set("data", JSON.stringify(body));
    form.set("file", file);
    init = { method: "POST", body: form };
  } else {
    init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  }
  const moves = body.op === "confirm" || body.op === "approve";
  const lost = moves
    ? "Se cortó la conexión. No lo repitas: mira cómo quedó en «Últimas acciones»."
    : "No hay conexión. Inténtalo de nuevo.";
  let response: Response;
  try {
    response = await fetch("/api/ops/bot", { ...init, credentials: "include", cache: "no-store" });
  } catch {
    throw new Error(lost);
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !data) throw new Error(data?.error ?? lost);
  return data;
}
