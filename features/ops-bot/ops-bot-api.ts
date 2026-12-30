export type ClienteHit = { id: string; name: string; detail?: string };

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

/** Una cuenta y su dueño, encontrada por su ID o su nombre. */
export type AccountHit = {
  advertiserId: string;
  name: string;
  bmBucket: string | null;
  clienteId: string | null;
  clienteName: string | null;
  /** Está en nuestros BM. */
  ours: boolean;
};

export type FreeAccounts = {
  accounts: Array<{ advertiserId: string; name: string; bmBucket: string }>;
  failed: string[];
};

export class BotCallError extends Error {
  constructor(
    message: string,
    /** No se sabe si se hizo: hay que mirar antes de repetir. */
    readonly uncertain: boolean,
  ) {
    super(message);
    this.name = "BotCallError";
  }
}

export type CallBot = <T>(body: Record<string, unknown>, file?: File | null) => Promise<T>;

export const callBot: CallBot = async <T>(body: Record<string, unknown>, file?: File | null): Promise<T> => {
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
    throw new BotCallError(lost, moves);
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !data) throw new BotCallError(data?.error ?? lost, moves && (!data || response.status >= 500));
  return data;
};
