/**
 * Reglas compartidas del asistente de soporte del cliente (servidor y navegador).
 * Sin dependencias de servidor: se importa también desde el componente.
 */

/** WhatsApp humano de Holistic (único canal con asesor). */
export const SUPPORT_WHATSAPP_E164 = "51933484150";
export const SUPPORT_WHATSAPP_DISPLAY = "933 484 150";

export const MAX_USER_CHARS = 600;
export const MAX_HISTORY_TURNS = 8;
/** El botón de asesor se habilita después de tantas respuestas de la IA. */
export const HUMAN_AFTER_AI_REPLIES = 2;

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

/** Habilita el botón de asesor: la IA ya respondió 2 veces o el cliente lo pidió. */
export function shouldOfferHuman(input: {
  lastUserText: string;
  priorAssistantReplies: number;
  escalated?: boolean;
}): boolean {
  return (
    Boolean(input.escalated) ||
    wantsHuman(input.lastUserText) ||
    input.priorAssistantReplies + 1 >= HUMAN_AFTER_AI_REPLIES
  );
}

export function buildWhatsAppUrl(prefill: string): string {
  return `https://wa.me/${SUPPORT_WHATSAPP_E164}?text=${encodeURIComponent(prefill)}`;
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
