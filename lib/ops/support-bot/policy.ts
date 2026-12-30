import { TIKTOK_MIN_TOPUP_CENTS } from "@/lib/payments/tiktok-min-topup";

/**
 * Reglas del bot de soporte. Sin acceso a datos: se prueba solo y lo comparten
 * servidor y pantalla. La lista es cerrada: lo que no está aquí, no se hace.
 */

export const BOT_KINDS = [
  "asignar",
  "recargar",
  "transferir",
  "recuperar",
  "entre_clientes",
  "renombrar",
  "vincular",
  "desvincular",
] as const;

export type BotKind = (typeof BOT_KINDS)[number];

export type BotStatus =
  | "prepared"
  | "pending_approval"
  | "executing"
  | "succeeded"
  | "partial"
  | "failed"
  | "rejected"
  | "cancelled";

export const BOT_ACTIONS: Record<BotKind, { title: string; hint: string }> = {
  recargar: { title: "Recarga por chat", hint: "El cliente pagó por chat y tienes el comprobante." },
  asignar: { title: "Asignar saldo", hint: "Pasar saldo de su cartera a una cuenta ads." },
  transferir: { title: "Transferir entre cuentas", hint: "De una cuenta ads a otra del mismo cliente." },
  recuperar: { title: "Recuperar saldo", hint: "De una cuenta baneada o parada a su cartera." },
  entre_clientes: { title: "Pasar saldo a otro cliente", hint: "Quitarle a uno y dárselo a otro." },
  renombrar: { title: "Cambiar nombre", hint: "El nombre de una cuenta ads." },
  vincular: { title: "Vincular cuenta", hint: "Darle una cuenta libre, u otra por su ID, a un cliente." },
  desvincular: { title: "Desvincular cuenta", hint: "Quitarle una cuenta ads a un cliente." },
};

/** Tope por operación sin aprobación. */
export const BOT_MAX_CENTS = 500_00;
/** Mínimo para cargar una cuenta: solo en los BM que mueven efectivo; 10 y 30 no tienen. */
export function minTopUpCents(bmBucket: string | null): number {
  return bmBucket === "10" || bmBucket === "30" ? 0 : TIKTOK_MIN_TOPUP_CENTS;
}

/** Aviso si ese monto no puede entrar a la cuenta; nulo si puede. */
export function belowTikTokMinimum(amountCents: number, bmBucket: string | null): string | null {
  if (amountCents >= minTopUpCents(bmBucket)) return null;
  return `TikTok no acepta cargar menos de USD ${TIKTOK_MIN_TOPUP_CENTS / 100} en esa cuenta y serían USD ${(amountCents / 100).toFixed(2)}. Sube el monto o déjalo en la cartera.`;
}

/** Techo absoluto: por encima es casi seguro un error de tecleo. */
export const BOT_ABSOLUTE_MAX_CENTS = 20_000_00;

export const BLOCKED_MESSAGE =
  "Eso no lo puedo hacer. Solo hago recargas por chat, asignar, transferir y recuperar saldo, pasar saldo entre clientes, dar una cuenta ads libre, y cambiar el nombre, vincular o desvincular cuentas ads.";

export type BotInput = {
  kind: BotKind;
  clienteId: string;
  /** Advertiser de origen; vacío = cartera (solo entre clientes). */
  fromAdvertiserId: string | null;
  /** Advertiser de destino; vacío = se queda en la cartera. */
  toAdvertiserId: string | null;
  targetClienteId: string | null;
  amountCents: number | null;
  currency: "USD" | "PEN";
  newName: string | null;
  reason: string | null;
};

export class BotError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "BotError";
  }
}

export function isBotKind(value: unknown): value is BotKind {
  return typeof value === "string" && (BOT_KINDS as readonly string[]).includes(value);
}

/** "1,250.50", "1250,5" o "50" → centavos. Nulo si no es un monto claro. */
export function parseAmountCents(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  let raw = String(value).trim();
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(raw)) raw = raw.replace(/,/g, "");
  else if (/^\d+,\d{1,2}$/.test(raw)) raw = raw.replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(raw)) return null;
  const [whole, decimals = ""] = raw.split(".");
  const cents = Number(whole) * 100 + Number(decimals.padEnd(2, "0"));
  return cents > 0 ? cents : null;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, max) : null;
}

function clienteId(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value.trim()) ? value.trim() : null;
}

function advertiser(value: unknown): string | null {
  return typeof value === "string" && /^\d{10,25}$/.test(value.trim()) ? value.trim() : null;
}

/** Valida lo que manda la pantalla. Cualquier acción fuera de la lista se bloquea. */
export function parseBotInput(raw: Record<string, unknown>): BotInput {
  if (!isBotKind(raw.kind)) throw new BotError(BLOCKED_MESSAGE, 403);
  const kind = raw.kind;
  const input: BotInput = {
    kind,
    clienteId: clienteId(raw.clienteId) ?? "",
    fromAdvertiserId: advertiser(raw.fromAdvertiserId),
    toAdvertiserId: advertiser(raw.toAdvertiserId),
    targetClienteId: clienteId(raw.targetClienteId),
    amountCents: null,
    currency: raw.currency === "PEN" ? "PEN" : "USD",
    newName: null,
    reason: text(raw.reason, 300),
  };
  // Una cuenta suelta no tiene cliente: el servidor busca al dueño por el ID.
  if (!input.clienteId && kind !== "renombrar") throw new BotError("Elige el cliente.");

  const movesMoney = ["asignar", "recargar", "transferir", "recuperar", "entre_clientes"].includes(kind);
  if (movesMoney) {
    const blank = raw.amount == null || String(raw.amount).trim() === "";
    input.amountCents = parseAmountCents(raw.amount);
    // Recuperar sin monto = todo lo que quede.
    if (input.amountCents == null && !(kind === "recuperar" && blank)) {
      throw new BotError("Escribe un monto válido, por ejemplo 50 o 50.25.");
    }
    // Un tope en soles sería otro número; el de dólares se revisa con el crédito final.
    const max = input.currency === "PEN" && kind === "recargar" ? BOT_ABSOLUTE_MAX_CENTS * 4 : BOT_ABSOLUTE_MAX_CENTS;
    if (input.amountCents != null && input.amountCents > max) {
      throw new BotError("Ese monto es demasiado alto para el bot. Revisa que esté bien escrito.");
    }
    if (kind !== "recargar") input.currency = "USD";
  }

  switch (kind) {
    case "asignar":
      if (!input.toAdvertiserId) throw new BotError("Elige la cuenta ads que recibe el saldo.");
      break;
    case "transferir":
      if (!input.fromAdvertiserId || !input.toAdvertiserId) {
        throw new BotError("Elige la cuenta de origen y la de destino.");
      }
      if (input.fromAdvertiserId === input.toAdvertiserId) {
        throw new BotError("La cuenta de origen y la de destino deben ser distintas.");
      }
      break;
    case "recuperar":
      if (!input.fromAdvertiserId) throw new BotError("Elige la cuenta ads de donde sale el saldo.");
      break;
    case "entre_clientes":
      if (!input.targetClienteId) throw new BotError("Elige el cliente que recibe el saldo.");
      if (input.targetClienteId === input.clienteId) {
        throw new BotError("Son el mismo cliente. Usa «Transferir entre cuentas».");
      }
      if (!input.reason) throw new BotError("Escribe el motivo del movimiento.");
      break;
    case "renombrar": {
      if (!input.fromAdvertiserId) throw new BotError("Elige la cuenta ads.");
      input.newName = text(raw.newName, 100);
      if (!input.newName || input.newName.length < 3) {
        throw new BotError("Escribe el nombre nuevo (mínimo 3 letras).");
      }
      break;
    }
    case "vincular":
      if (!input.toAdvertiserId) throw new BotError("Escribe el ID de la cuenta ads (solo números).");
      break;
    case "desvincular":
      if (!input.fromAdvertiserId) throw new BotError("Elige la cuenta ads.");
      if (!input.reason) throw new BotError("Escribe el motivo.");
      break;
  }
  return input;
}

/** Motivos por los que soporte no lo ejecuta solo. Vacío = va directo. */
export function approvalReasons(input: { amountCents: number | null; extra?: string[] }): string[] {
  const reasons = [...(input.extra ?? [])];
  if ((input.amountCents ?? 0) > BOT_MAX_CENTS) {
    reasons.unshift(`Pasa el tope de USD ${(BOT_MAX_CENTS / 100).toFixed(0)} por operación.`);
  }
  return reasons;
}

export type VoucherCheck = {
  confirmed: boolean;
  confidence: number;
  detectedAmount: number | null;
  detectedCurrency: "USD" | "PEN" | null;
  operationCode: string | null;
  destinationVerified?: boolean;
  receiptScreeningPassed?: boolean;
  currencyConsistent?: boolean;
  analysisMode: string;
};

/**
 * Qué hacer con un comprobante que ya pasó la revisión de repetidos.
 * - Monto o moneda distintos: se bloquea, hay que corregir.
 * - No se pudo leer bien: lo aprueba un super admin.
 * - Bien leído pero sin cuenta destino visible (Yape): soporte confirma que llegó.
 */
export function judgeVoucher(
  check: VoucherCheck,
  expected: { amountCents: number; currency: "USD" | "PEN" },
): { error: string | null; approval: string | null; mustConfirmArrival: boolean } {
  const ok = { error: null, approval: null, mustConfirmArrival: false };
  if (check.analysisMode !== "openai_vision" && check.analysisMode !== "claude_vision") {
    return { ...ok, approval: "No se pudo leer el comprobante automáticamente." };
  }
  if (check.detectedCurrency && check.detectedCurrency !== expected.currency) {
    return { ...ok, error: `El comprobante está en ${check.detectedCurrency === "PEN" ? "soles" : "dólares"}. Cambia la moneda.` };
  }
  if (check.detectedAmount != null && Math.round(check.detectedAmount * 100) !== expected.amountCents) {
    return {
      ...ok,
      error: `El comprobante dice ${check.detectedAmount.toFixed(2)} y escribiste ${(expected.amountCents / 100).toFixed(2)}. Corrige el monto.`,
    };
  }
  if (check.receiptScreeningPassed !== true) {
    return { ...ok, approval: "La imagen no parece un pago completado o muestra señales de edición." };
  }
  if (check.currencyConsistent === false) {
    return { ...ok, approval: "La moneda del pago y la de la cuenta de destino no coinciden." };
  }
  const code = (check.operationCode ?? "").replace(/[\s.\-_/]+/g, "");
  if (check.detectedAmount == null || !check.detectedCurrency || code.length < 4 || check.confidence < 0.82) {
    return { ...ok, approval: "No se lee bien el monto, la moneda o el número de operación." };
  }
  return { ...ok, mustConfirmArrival: check.destinationVerified !== true };
}

export type BotDraft = {
  kind: BotKind;
  cliente: string | null;
  cuenta: string | null;
  clienteDestino: string | null;
  cuentaDestino: string | null;
  monto: string | null;
  moneda: "USD" | "PEN" | null;
  nombreNuevo: string | null;
  /** Pidió "una cuenta libre", sin decir cuál. */
  cuentaLibre: boolean;
  /** BM que nombró, si lo dijo. */
  bm: string | null;
  motivo: string | null;
  /** Recuperar sin decir cuánto: todo el saldo. */
  todo: boolean;
  /** Todos los ID de cuentas del mensaje, en orden. */
  cuentas: string[];
};

/** Acciones que aceptan varias cuentas en un solo pedido. */
export const BATCH_KINDS: readonly BotKind[] = ["vincular", "desvincular", "recuperar"];
export const BATCH_MAX = 10;

/** ID de cuentas ads dentro de un texto. Un celular o un número de operación son más cortos. */
export function accountIds(value: string): string[] {
  return [...new Set(value.match(/(?<!\d)\d{15,25}(?!\d)/g) ?? [])];
}

export function emailsIn(value: string): string[] {
  const found = value.match(/[^\s,;:<>()"'«»]+@[^\s,;:<>()"'«»]+\.[a-z]{2,}/gi) ?? [];
  return [...new Set(found.map((e) => e.toLowerCase()))];
}

function bmBucket(value: unknown): string | null {
  const bm = String(value ?? "").replace(/\D/g, "");
  return ["10", "30", "200", "300"].includes(bm) ? bm : null;
}

/** Lo que entendió la IA solo sirve para llenar el formulario; aquí se recorta a la lista. */
export function sanitizeDraft(raw: unknown): BotDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isBotKind(r.accion)) return null;
  const cents = parseAmountCents(r.monto);
  const said = (value: unknown, max: number) => (value === "null" ? null : text(value, max));
  const receiver = said(r.cliente_destino, 80);
  const links = r.accion === "vincular";
  return {
    kind: r.accion,
    // Con un solo cliente, a veces la IA lo pone como "destino".
    cliente: said(r.cliente, 80) ?? (r.accion === "entre_clientes" ? null : receiver),
    cuenta: said(r.cuenta, 100),
    clienteDestino: r.accion === "entre_clientes" ? receiver : null,
    cuentaDestino: said(r.cuenta_destino, 100),
    monto: cents ? (cents / 100).toFixed(2).replace(/\.00$/, "") : null,
    moneda: r.moneda === "PEN" || r.moneda === "USD" ? r.moneda : null,
    nombreNuevo: said(r.nombre_nuevo, 100),
    cuentaLibre: links && r.cuenta_libre === true,
    bm: links ? bmBucket(r.bm) : null,
    motivo: said(r.motivo, 300),
    todo: false,
    cuentas: [],
  };
}

const plain = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Monto dicho en el mensaje, ya sin ID, correos ni BM. Solo si hay uno claro. */
function amountIn(rest: string): { cents: number; currency: "USD" | "PEN" | null } | null {
  const unit = /(us\$|\$|\busd|\bs\s*\/\.?)\s*(\d[\d.,]*)|(\d[\d.,]*)\s*(usd\b|dolar(?:es)?\b|sol(?:es)?\b|\$|s\/)/g;
  const found = [...rest.matchAll(unit)].map((m) => ({ raw: m[2] ?? m[3], unit: m[1] ?? m[4] }));
  if (found.length > 1) return null;
  const said = found[0] ?? {
    // "asigna 50 a…": el número va pegado al verbo. "Tienda 3" no es un monto.
    raw: /\b(?:asign|pon|pas|transf|recuper|devuelv|quit|carg|recarg|sum|agreg|sac|muev|abon)\w*\s+(\d[\d.,]*)(?=\s|$)/.exec(rest)?.[1],
    unit: null,
  };
  const cents = parseAmountCents(said.raw?.replace(/[.,]+$/, ""));
  if (!cents) return null;
  return { cents, currency: !said.unit ? null : /^s/.test(said.unit) ? "PEN" : "USD" };
}

/**
 * Los ID, correos y montos se copian del mensaje, no de la IA: ella puede cambiar un
 * dígito u omitirlos. Lo que la IA diga y no esté escrito se descarta.
 */
export function completeDraft(draft: BotDraft, message: string): BotDraft {
  const { kind } = draft;
  const ids = accountIds(message);
  const emails = emailsIn(message);
  const account = (value: string | null) => {
    if (!value) return null;
    const id = accountIds(value)[0];
    if (id) return ids.includes(id) ? id : null;
    return /^\d{8,}$/.test(value) ? null : value;
  };
  const isId = (value: string | null) => value != null && ids.includes(value);
  let cuenta = account(draft.cuenta);
  let cuentaDestino = account(draft.cuentaDestino);
  if (ids.length) {
    if (["asignar", "recargar", "vincular"].includes(kind)) {
      cuentaDestino = isId(cuentaDestino) ? cuentaDestino : isId(cuenta) ? cuenta : ids[0];
      cuenta = null;
    } else if (["recuperar", "renombrar", "desvincular"].includes(kind)) {
      cuenta = isId(cuenta) ? cuenta : isId(cuentaDestino) ? cuentaDestino : ids[0];
      cuentaDestino = null;
    } else {
      // "a la 77… desde la 78…": la primera es el destino.
      const before = plain(message.slice(0, message.indexOf(ids[0])));
      const firstReceives = /\b(a|hacia|para)( la| esta)?( cuenta)?( ads)?( con)?( id)?\s*:?\s*$/.test(before);
      if (ids.length > 1) {
        if (!(isId(cuenta) && isId(cuentaDestino) && cuenta !== cuentaDestino)) {
          [cuenta, cuentaDestino] = firstReceives ? [ids[1], ids[0]] : [ids[0], ids[1]];
        }
      } else if (!isId(cuenta) && !isId(cuentaDestino)) {
        if (firstReceives) cuentaDestino = ids[0];
        else cuenta = ids[0];
      }
    }
  }

  const person = (value: string | null) => {
    if (!value) return null;
    const email = emailsIn(value)[0];
    if (email) return emails.includes(email) ? email : null;
    return /^\d+$/.test(value) ? null : value;
  };
  let cliente = person(draft.cliente);
  let clienteDestino = person(draft.clienteDestino);
  const free = emails.filter((e) => e !== cliente && e !== clienteDestino);
  cliente ??= free.shift() ?? null;
  if (kind === "entre_clientes") clienteDestino ??= free.shift() ?? null;

  let nombreNuevo = draft.nombreNuevo;
  if (kind === "renombrar") {
    // Tras los dos puntos el nombre va tal cual: la IA a veces lo recorta.
    const literal = /(?:nombre(?: nuevo)?|(?:se )?llam\w+)(?: es| de)?\s*:\s*([^\n]+)/i.exec(message)?.[1];
    if (literal) {
      nombreNuevo = text(literal.replace(/[\s,.]*(por ?fa(vor)?|pls|gracias)[\s.!]*$/i, "").replace(/^["«“\s]+|["»”\s]+$/g, ""), 100) ?? nombreNuevo;
    }
    nombreNuevo ??= text(/(?:a nombre de|nombre nuevo|nuevo nombre|(?:se )?llam\w+)\s*(?:es\s*)?:?\s*["«“]?([^"»”]{3,100})/i.exec(message)?.[1], 100);
    // "a nombre de: X" es el nombre nuevo, no un cliente.
    if (cliente && nombreNuevo && plain(cliente) === plain(nombreNuevo)) cliente = null;
  }

  let rest = plain(message);
  for (const known of [...ids, ...emails.map(plain)]) rest = rest.split(known).join(" ");
  rest = rest.replace(/\bbm\s*\d+/g, " ");
  const money = ["recargar", "asignar", "transferir", "recuperar", "entre_clientes"].includes(kind);
  const amount = money && !draft.monto ? amountIn(rest) : null;
  const monto = draft.monto ?? (amount ? (amount.cents / 100).toFixed(2).replace(/\.00$/, "") : null);
  const whole = /\btodo\b/.test(rest) || !/\d|\b(dolar|usd|soles|mitad|parte)/.test(rest);
  // El motivo queda guardado a su nombre: solo vale si lo escribió así.
  const motivo = draft.motivo && plain(message).includes(plain(draft.motivo)) && draft.motivo.length >= 3 ? draft.motivo : null;

  return {
    ...draft,
    cliente,
    clienteDestino,
    cuenta,
    cuentaDestino,
    nombreNuevo,
    monto,
    moneda: draft.moneda ?? amount?.currency ?? null,
    motivo,
    todo: kind === "recuperar" && !monto && whole,
    cuentas: ids,
  };
}

/** Respaldo sin IA: reconoce la acción por palabras; el resto lo llena soporte. */
/** Lo que nunca se hace, aunque la IA lo confunda con una acción permitida. */
export function isForbidden(message: string): boolean {
  return /\b(regala(le|les|me)?|regalar(le|les)?)\b|\bsin (comprobante|pagar)\b|\b(baj|sub|cambi|quit|ajust)\w* .{0,15}\bcomision/.test(plain(message));
}

export function draftFromKeywords(message: string): BotDraft | null {
  const m = plain(message);
  if (isForbidden(message)) return null;
  const rules: Array<[RegExp, BotKind]> = [
    [/\b(desvincul|desconect|desenlaz)|^(?!.*(saldo|usd|dolar|soles|\$)).*\bquit\w* .*\bcuentas?\b/, "desvincular"],
    [/\b(vincul|enlaz)|^(?!.*(saldo|usd|dolar|soles|\$|crea)).*\b(da|dar|dame|dale|darle|denle|asign\w*|pasa\w*|entreg\w*|necesit\w*|quier\w*)\b.*cuentas? (ads )?libres?\b/, "vincular"],
    [/\b(renombr|cambi\w* (el |de )?nombre|nombre nuevo|nuevo nombre|pon\w* (de |el )?nombre)/, "renombrar"],
    // "darle las siguientes cuentas a ana@…" con sus ID.
    [/^(?!.*(saldo|usd|dolar|soles|\$|\b(crea|borr|elimin)))(?=[^]*\d{15})(?=[^]*\bcuentas?\b)[^]*\b(da|dar|dame|dale|darle|darselas?|dasel[ao]s?|denle|asign\w*|pasa\w*|entreg\w*)\b/, "vincular"],
    [/\b(otro cliente|otra persona|quit\w* .*(saldo|usd|dolares).* (y )?(asign|da|pas))/, "entre_clientes"],
    [/\b(recuper|(devolv|devuelv)\w* .*(cartera|tarjeta)|banea)/, "recuperar"],
    [/\b(transfi?er|transfier|pasa\w* .*cuenta)|\b(muev|mover|pasa)\w*\b.*\d{15}.*\d{15}/, "transferir"],
    [/\b(recarg|comprobante|voucher|yape|pago por chat)/, "recargar"],
    [/\b(asign|(pon|carg|met|agreg|sum)\w* .*(\d|saldo).*\b(cuenta|\d{15}))/, "asignar"],
  ];
  const kind = rules.find(([re]) => re.test(m))?.[1];
  if (!kind) return null;
  const draft: BotDraft = {
    kind,
    cliente: null,
    cuenta: null,
    clienteDestino: null,
    cuentaDestino: null,
    monto: null,
    moneda: null,
    nombreNuevo: null,
    cuentaLibre: kind === "vincular" && /\blibres?\b/.test(m),
    bm: bmBucket(/\bbm ?(\d{2,3})\b/.exec(m)?.[1]),
    motivo: null,
    todo: false,
    cuentas: [],
  };
  return completeDraft(draft, message);
}

export type BotSummary = {
  title: string;
  rows: Array<{ label: string; value: string }>;
  warnings: string[];
  /** Texto de la casilla obligatoria antes de confirmar. */
  mustConfirm: string | null;
};

export type BotResult = {
  message: string;
  steps: string[];
  notes: string[];
};

export type BotActionView = {
  id: string;
  kind: BotKind;
  status: BotStatus;
  clienteName: string;
  actorEmail: string;
  amountCents: number | null;
  approvalReasons: string[];
  summary: BotSummary;
  result: BotResult | null;
  error: string | null;
  createdAt: string;
  /** Quedó a medias (corte o demora): hay que revisarla a mano, no repetirla. */
  stuck: boolean;
  voucherUrl?: string | null;
};
