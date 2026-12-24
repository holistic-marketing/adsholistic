import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";

/**
 * Chat de la landing: reglas compartidas por la ventana y la ruta `/api/public/landing-chat`.
 * El interesado se guarda en el CRM de Hecom (repo hecom-club, `api/_crmLeadsWeb.js`).
 */
export const LANDING_CHAT_LIMITS = { name: 120, email: 160, phone: 30, message: 1000 } as const;

export type LandingChatField = "name" | "phone" | "email" | "message";

export type LandingChatLead = {
  leadKey: string;
  name: string;
  phone: string;
  email: string;
  message: string;
};

export type LandingChatResult =
  | { ok: true; lead: LandingChatLead }
  | { ok: false; field: LandingChatField | null };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const LEAD_KEY_RE = /^[a-zA-Z0-9-]{16,64}$/;

/** WhatsApp en E.164. Con «+» manda el prefijo escrito; sin él, el país elegido. */
export function landingChatPhone(raw: string, country: string): string | null {
  if (!/^\+?[\d\s().-]+$/.test(raw.trim())) return null;
  try {
    const phone = parsePhoneNumberFromString(raw.trim(), {
      defaultCountry: country as CountryCode,
      extract: false,
    });
    return phone && !phone.ext && phone.isPossible() ? phone.number : null;
  } catch {
    return null;
  }
}

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const clean = value.trim();
  return clean && clean.length <= max ? clean : null;
};

export function parseLandingChat(input: unknown): LandingChatResult {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const leadKey = text(body.leadKey, 64);
  if (!leadKey || !LEAD_KEY_RE.test(leadKey)) return { ok: false, field: null };

  const name = text(body.name, LANDING_CHAT_LIMITS.name);
  if (!name) return { ok: false, field: "name" };

  const rawPhone = text(body.phone, LANDING_CHAT_LIMITS.phone);
  const phone = rawPhone && landingChatPhone(rawPhone, String(body.country ?? ""));
  if (!phone) return { ok: false, field: "phone" };

  const email = text(body.email, LANDING_CHAT_LIMITS.email)?.toLowerCase();
  if (!email || !EMAIL_RE.test(email)) return { ok: false, field: "email" };

  const message = text(body.message, LANDING_CHAT_LIMITS.message);
  if (!message) return { ok: false, field: "message" };

  return { ok: true, lead: { leadKey, name: name.replace(/\s+/g, " "), phone, email, message } };
}

/** Fila de `crm_leads_web` (Supabase de Hecom). `proyecto` y `ruta` son la fuente que reconoce el CRM. */
export function landingChatRow(lead: LandingChatLead, page: string) {
  return {
    proyecto: "adsholistic",
    ruta: "chat-adsholistic",
    lead_key: lead.leadKey,
    etapa: "completo",
    nombre: lead.name,
    email: lead.email,
    telefono: lead.phone,
    respuestas: [{ pregunta: "Mensaje", respuesta: lead.message }],
    pagina: page,
  };
}
