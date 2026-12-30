import { parseAmountCents, type BotDraft, type BotKind } from "@/lib/ops/support-bot/policy";

/** Qué pregunta el bot en cada acción y en qué orden. Sin pantalla ni red: se prueba solo. */

export type FieldKey =
  | "cliente"
  | "cuentaOrigen"
  | "clienteDestino"
  | "cuentaDestino"
  | "monto"
  | "nombre"
  | "motivo"
  | "comprobante";

export type Value = {
  /** Lo que ve soporte. */
  text: string;
  /** Id del cliente o de la cuenta; vacío = su cartera. */
  id?: string;
  amount?: string;
  currency?: "USD" | "PEN";
};
export type Values = Partial<Record<FieldKey, Value>>;

export type Field = {
  key: FieldKey;
  label: string;
  ask: string;
  placeholder: string;
  type: "cliente" | "cuenta" | "libre" | "monto" | "texto" | "archivo";
  /** De qué cliente son las cuentas. */
  owner?: "cliente" | "clienteDestino";
  /** La cuenta recibe saldo: no sirve si está inactiva o bloqueada. */
  receives?: boolean;
  /** Se puede elegir la cartera en vez de una cuenta. */
  wallet?: boolean;
  /** Acepta "todo el saldo". */
  all?: boolean;
  /** Es el monto de un pago: puede ser en soles. */
  payment?: boolean;
  maxLength?: number;
};

/** Con el ID de la cuenta basta: de ahí sale el cliente. */
const cliente: Field = {
  key: "cliente",
  label: "Cliente",
  ask: "¿Qué cuenta ads es? Pega el ID. Si no lo tienes, pon el correo o el nombre del cliente.",
  placeholder: "ID de la cuenta, correo o nombre",
  type: "cliente",
};
const monto: Field = { key: "monto", label: "Monto", ask: "¿Cuánto, en dólares?", placeholder: "Ej.: 150.50", type: "monto" };
const origen: Field = { key: "cuentaOrigen", label: "Cuenta ads", ask: "¿Qué cuenta ads? Pon el nombre o el ID.", placeholder: "Nombre o ID de la cuenta", type: "cuenta", owner: "cliente" };
const destino: Field = { ...origen, key: "cuentaDestino", receives: true };
const motivo: Field = { key: "motivo", label: "Motivo", ask: "¿Por qué? Queda guardado con tu nombre.", placeholder: "Motivo", type: "texto", maxLength: 300 };

export const FLOWS: Record<BotKind, { group: "Saldo" | "Cuentas ads"; icon: string; fields: Field[] }> = {
  recargar: {
    group: "Saldo",
    icon: "M20 4H4a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 4 17h3v4l5-4h8a1.5 1.5 0 0 0 1.5-1.5v-10A1.5 1.5 0 0 0 20 4zM12 7.5v6M9 10.5h6",
    fields: [
      { ...cliente, ask: "¿Quién pagó? Pon su correo, su nombre o el ID de su cuenta ads." },
      { ...monto, label: "Pagó", ask: "¿Cuánto pagó? Pon el mismo monto del comprobante, por ejemplo S/ 100 o 30 dólares.", placeholder: "Ej.: S/ 100", payment: true },
      { key: "comprobante", label: "Comprobante", ask: "Adjunta el comprobante de pago (imagen o PDF). También puedes pegarlo o arrastrarlo aquí.", placeholder: "Pega o adjunta el comprobante", type: "archivo" },
      { ...destino, label: "Va a", ask: "¿A dónde va el saldo?", wallet: true },
    ],
  },
  asignar: {
    group: "Saldo",
    icon: "M18 8.5V4.5H5a2 2 0 0 0 0 4h15.5V20H5a2 2 0 0 1-2-2V6.5M16.5 14.2h.1",
    fields: [
      { ...cliente, ask: "¿A qué cuenta ads le asigno saldo? Pega el ID, o pon el correo o el nombre del cliente." },
      { ...destino, ask: "¿A qué cuenta ads? Pon el nombre o el ID." },
      monto,
    ],
  },
  transferir: {
    group: "Saldo",
    icon: "M4 8h16M16 4l4 4-4 4M20 16H4M8 12l-4 4 4 4",
    fields: [
      { ...cliente, ask: "¿De qué cuenta ads sale el saldo? Pega el ID, o pon el correo o el nombre del cliente." },
      { ...origen, label: "Sale de", ask: "¿De qué cuenta ads sale el saldo?" },
      { ...destino, label: "Entra a", ask: "¿A qué cuenta ads entra?" },
      monto,
    ],
  },
  recuperar: {
    group: "Saldo",
    icon: "M3.5 4v5.5H9M3.9 9.5A9 9 0 1 1 3 13.5",
    fields: [
      cliente,
      { ...origen, ask: "¿De qué cuenta ads recupero el saldo? Pon el nombre o el ID." },
      { ...monto, ask: "¿Cuánto recupero, en dólares?", all: true },
    ],
  },
  entre_clientes: {
    group: "Saldo",
    icon: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20v-1.5A4.5 4.5 0 0 1 7 14h4a4.5 4.5 0 0 1 4.5 4.5V20M16 4.3a3.5 3.5 0 0 1 0 6.5M18.5 14.4a4.5 4.5 0 0 1 3 4.2V20",
    fields: [
      { ...cliente, label: "Se le quita a", ask: "¿A quién le quito el saldo? Pon su correo, su nombre o el ID de su cuenta ads." },
      { ...origen, label: "Sale de", ask: "¿De dónde sale el saldo?", wallet: true },
      { ...cliente, key: "clienteDestino", label: "Se le da a", ask: "¿A quién se lo doy? Pon su correo, su nombre o el ID de su cuenta ads." },
      { ...destino, label: "Entra a", ask: "¿A dónde entra el saldo?", owner: "clienteDestino", wallet: true },
      monto,
      motivo,
    ],
  },
  renombrar: {
    group: "Cuentas ads",
    icon: "M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 0l.5.5a2.1 2.1 0 0 1 0 3L8.5 19 4 20zM14 6.5l3.5 3.5",
    fields: [
      cliente,
      { ...origen, ask: "¿A qué cuenta ads le cambio el nombre?" },
      { key: "nombre", label: "Nombre nuevo", ask: "¿Cuál es el nombre nuevo?", placeholder: "Nombre nuevo", type: "texto", maxLength: 100 },
    ],
  },
  vincular: {
    group: "Cuentas ads",
    icon: "M10 14a4.5 4.5 0 0 0 6.4 0l3.3-3.3a4.5 4.5 0 0 0-6.4-6.4L12 5.6M14 10a4.5 4.5 0 0 0-6.4 0l-3.3 3.3a4.5 4.5 0 0 0 6.4 6.4l1.3-1.3",
    fields: [
      { ...cliente, ask: "¿A qué cliente se la doy? Pon su correo o su nombre.", placeholder: "Correo o nombre del cliente" },
      { key: "cuentaDestino", label: "Cuenta ads", ask: "¿Qué cuenta le doy? Elige una libre o pega el ID de otra. Pueden ser varios ID.", placeholder: "Cuenta libre o ID", type: "libre" },
    ],
  },
  desvincular: {
    group: "Cuentas ads",
    icon: "M13.3 7.3l3-3a4.5 4.5 0 0 1 6.4 6.4l-3 3M10.7 16.7l-3 3a4.5 4.5 0 0 1-6.4-6.4l3-3M8 3v2.5M3 8h2.5M16 21v-2.5M21 16h-2.5",
    fields: [
      { ...cliente, ask: "¿Qué cuenta ads quito? Pega el ID, o pon el correo o el nombre del cliente." },
      { ...origen, ask: "¿Qué cuenta ads le quito? Pon el nombre o el ID." },
      motivo,
    ],
  },
};

export const KIND_ORDER = (["recargar", "asignar", "transferir", "recuperar", "entre_clientes", "vincular", "renombrar", "desvincular"] satisfies BotKind[]) as BotKind[];

export const fieldOf = (kind: BotKind, key: string): Field | null => FLOWS[kind].fields.find((f) => f.key === key) ?? null;

/** La cuenta que sale del mismo dueño que pide `key`: con su ID se llenan las dos. */
export const accountFieldFor = (kind: BotKind, key: FieldKey): Field | null => FLOWS[kind].fields.find((f) => f.type === "cuenta" && f.owner === key) ?? null;

export const nextField = (kind: BotKind, values: Values): Field | null => FLOWS[kind].fields.find((f) => !values[f.key]) ?? null;

/** Quita un dato y los que dependen de él: otro cliente tiene otras cuentas. */
export function clearField(kind: BotKind, values: Values, key: FieldKey): Values {
  const next = { ...values };
  delete next[key];
  for (const field of FLOWS[kind].fields) if (field.owner === key) delete next[field.key];
  return next;
}

/** Fila del resumen que manda el servidor → dato que la cambia (para el lápiz). */
export function fieldForRow(kind: BotKind, label: string): FieldKey | null {
  const map: Record<string, FieldKey> = {
    Cliente: "cliente",
    "Sale de": "cliente",
    Origen: "cuentaOrigen",
    "Lo recibe": "clienteDestino",
    "Va a": "cuentaDestino",
    Monto: "monto",
    "Pagó": "monto",
    "Operación": "comprobante",
    Motivo: "motivo",
    "Nombre actual": "cuentaOrigen",
    "Nombre nuevo": "nombre",
    Cuenta: kind === "vincular" ? "cuentaDestino" : "cuentaOrigen",
  };
  const key = map[label];
  return key && fieldOf(kind, key) ? key : null;
}

/** "S/ 100", "30 dólares", "1,250.50" → monto y moneda (nula si no la dijo). */
export function readAmount(text: string): { amount: string; currency: "USD" | "PEN" | null } | null {
  const soles = /s\s*\/|\bsol(es)?\b|\bpen\b/i.test(text);
  const dollars = /\$|\busd\b|d[oó]lar/i.test(text);
  if (soles && dollars) return null;
  const strict = text.replace(/s\s*\/\.?|us\$|\$|\busd\b|\bpen\b|\bsol(es)?\b|d[oó]lar(es)?|\s/gi, "");
  // "son 50 dólares porfa": vale si hay un solo número y no es negativo ni un porcentaje.
  const numbers = text.match(/\d[\d.,]*/g) ?? [];
  const alone = numbers.length === 1 && !/-\s*\d|\d\s*%/.test(text) ? numbers[0].replace(/[.,]+$/, "") : null;
  const cents = parseAmountCents(strict) ?? parseAmountCents(alone);
  if (cents == null) return null;
  return { amount: (cents / 100).toFixed(2), currency: soles ? "PEN" : dollars ? "USD" : null };
}

export const usd = (cents: number) => `USD ${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function amountValue(amount: string, currency: "USD" | "PEN"): Value {
  return { text: `${currency === "PEN" ? "S/" : "USD"} ${amount}`, amount, currency };
}

/** Lo que ya dijo en su mensaje: se busca cuando le toque el turno a cada dato. */
export function hintsFromDraft(draft: BotDraft): Partial<Record<FieldKey, string>> {
  const { kind } = draft;
  const symbol = draft.moneda === "PEN" ? "S/ " : draft.moneda === "USD" ? "USD " : "";
  const single = ["asignar", "recargar", "vincular"].includes(kind);
  const hints: Partial<Record<FieldKey, string | null>> = {
    cliente: draft.cliente,
    cuentaOrigen: draft.cuenta ?? (["recuperar", "renombrar", "desvincular"].includes(kind) ? draft.cuentaDestino : null),
    clienteDestino: draft.clienteDestino,
    cuentaDestino: draft.cuentaDestino ?? (single ? draft.cuenta : null),
    monto: draft.monto ? `${symbol}${draft.monto}` : null,
    nombre: draft.nombreNuevo,
    motivo: draft.motivo,
  };
  if (draft.todo) hints.monto = "todo";
  // "La cuenta de Ana": Ana es el cliente, no el nombre de la cuenta.
  const person = [draft.cliente, draft.clienteDestino];
  if (person.includes(hints.cuentaOrigen ?? "")) hints.cuentaOrigen = null;
  if (person.includes(hints.cuentaDestino ?? "")) hints.cuentaDestino = null;
  // "Una cuenta libre" no es el nombre de una cuenta: se elige de la lista.
  if (kind === "vincular" && !/^\d{10,25}$/.test(hints.cuentaDestino ?? "")) hints.cuentaDestino = null;
  return Object.fromEntries(Object.entries(hints).filter(([key, value]) => value && fieldOf(kind, key)));
}

/** Datos para el servidor. Él vuelve a validar todo. */
export function toRequest(kind: BotKind, values: Values): Record<string, unknown> {
  return {
    kind,
    clienteId: values.cliente?.id ?? null,
    targetClienteId: values.clienteDestino?.id ?? null,
    fromAdvertiserId: values.cuentaOrigen?.id || null,
    toAdvertiserId: values.cuentaDestino?.id || null,
    amount: values.monto?.amount ?? "",
    currency: values.monto?.currency ?? "USD",
    newName: values.nombre?.text ?? "",
    reason: values.motivo?.text ?? "",
  };
}
