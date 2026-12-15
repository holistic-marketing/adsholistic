/**
 * Reglas compartidas del asistente de soporte del cliente (servidor y navegador).
 * Sin dependencias de servidor: se importa también desde el componente.
 */

/** WhatsApp del asesor: saldo, pagos, cuentas, campañas y todo lo que no sea un fallo de la plataforma. */
export const ADVISOR_WHATSAPP_E164 = "51982295611";
export const ADVISOR_WHATSAPP_DISPLAY = "982 295 611";
/** WhatsApp de soporte técnico: solo cuando falla el software (Ads Holistic). */
export const SOFTWARE_WHATSAPP_E164 = "51933484150";
export const SOFTWARE_WHATSAPP_DISPLAY = "933 484 150";

export type ContactKind = "asesor" | "software";

export function contactInfo(kind: ContactKind): { e164: string; display: string; label: string } {
  return kind === "software"
    ? { e164: SOFTWARE_WHATSAPP_E164, display: SOFTWARE_WHATSAPP_DISPLAY, label: "Soporte técnico" }
    : { e164: ADVISOR_WHATSAPP_E164, display: ADVISOR_WHATSAPP_DISPLAY, label: "Hablar con un asesor" };
}

export const MAX_USER_CHARS = 600;
export const MAX_HISTORY_TURNS = 12;
/** Sin pedirlo, el contacto del asesor aparece en el mensaje número 5 del cliente. */
export const HUMAN_AFTER_USER_MESSAGES = 5;

export type BotTurn = { role: "user" | "assistant"; content: string };

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

const HUMAN_PATTERNS: RegExp[] = [
  /\basesor(a)?\b/,
  /\bhumano\b/,
  /\bpersona real\b/,
  /\bagente\b/,
  /\bejecutiv[oa]\b/,
  /\boperador(a)?\b/,
  /\bhablar con (alguien|una persona|un humano|soporte|un asesor)\b/,
  /\bquiero (hablar|que me atienda)/,
  /\bsoporte humano\b/,
  /\bwhats?app\b/,
];

/** El cliente pide, con cualquier palabra común, hablar con una persona. */
export function wantsHuman(text: string): boolean {
  const t = fold(text);
  return HUMAN_PATTERNS.some((re) => re.test(t));
}

/** Pidió un asesor en algún mensaje anterior (sin contar el último). */
export function askedForHumanBefore(turns: BotTurn[]): boolean {
  return turns.slice(0, -1).some((t) => t.role === "user" && wantsHuman(t.content));
}

export function countUserMessages(turns: BotTurn[]): number {
  return turns.filter((t) => t.role === "user").length;
}

/**
 * Habilita el contacto del asesor: ya lo había pedido y el cliente explicó qué necesita,
 * la IA creó un aviso para el equipo, o ya van 5 mensajes del cliente.
 */
export function shouldOfferHuman(input: {
  userMessageCount: number;
  humanRequestedBefore: boolean;
  escalated?: boolean;
}): boolean {
  return (
    Boolean(input.escalated) ||
    input.humanRequestedBefore ||
    input.userMessageCount >= HUMAN_AFTER_USER_MESSAGES
  );
}

const SOFTWARE_PATTERNS: RegExp[] = [
  /\bno (me )?(carga|abre|funciona la (plataforma|pagina|app|web))/,
  /\b(plataforma|pagina|panel|app|aplicacion|sistema|boton)\b.*\b(error|falla|fallo|caido|caida|bug|se cuelga|no responde|no carga|no abre|no funciona)\b/,
  /\b(error|falla|fallo|bug)\b.*\b(plataforma|pagina|panel|app|aplicacion|sistema)\b/,
  /\bno (puedo|logro|consigo) (entrar|ingresar|iniciar sesion|loguear|registrarme)\b/,
  /\bpantalla (en blanco|blanca)\b/,
  /\b(no me deja|no deja) (entrar|ingresar|iniciar sesion)\b/,
];

/** El problema parece ser de la plataforma (no de TikTok, saldo o campañas). */
export function looksLikeSoftwareIssue(text: string): boolean {
  const t = fold(text);
  return SOFTWARE_PATTERNS.some((re) => re.test(t));
}

/** El modelo marca al final de su respuesta `[[CONTACTO:SOFTWARE]]` si es un fallo de la plataforma. */
export function splitContactMarker(reply: string): { text: string; software: boolean } {
  const software = /\[\[\s*CONTACTO\s*:\s*SOFTWARE\s*\]\]/i.test(reply);
  const text = reply.replace(/\[\[\s*CONTACTO\s*:[^\]]*\]\]/gi, "").trim();
  return { text, software };
}

export function buildWhatsAppUrl(kind: ContactKind, prefill: string): string {
  return `https://wa.me/${contactInfo(kind).e164}?text=${encodeURIComponent(prefill)}`;
}

/** Texto que ya va escrito al abrir WhatsApp (solo lo que el cliente ya dijo). */
export function buildHumanPrefill(input: { name?: string | null; lastUserText?: string | null }): string {
  const name = (input.name ?? "").trim().slice(0, 60);
  const topic = (input.lastUserText ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
  const who = name ? `Hola, soy ${name} de Ads Holistic.` : "Hola, soy cliente de Ads Holistic.";
  return topic ? `${who} Necesito ayuda con: ${topic}` : `${who} Necesito hablar con un asesor.`;
}

/** Deja solo turnos válidos, recorta largos y se queda con los últimos. */
export function sanitizeTurns(raw: unknown): BotTurn[] {
  if (!Array.isArray(raw)) return [];
  const turns: BotTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") continue;
    const text = content.replace(/\u0000/g, "").trim().slice(0, role === "user" ? MAX_USER_CHARS : 1500);
    if (!text) continue;
    turns.push({ role, content: text });
  }
  const tail = turns.slice(-MAX_HISTORY_TURNS);
  // La conversación debe empezar con un mensaje del cliente.
  while (tail.length && tail[0].role !== "user") tail.shift();
  return tail;
}

export function countAssistantReplies(turns: BotTurn[]): number {
  return turns.filter((t) => t.role === "assistant").length;
}
