import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session.server";
import { hasPermission } from "@/lib/auth/permissions";
import { getSelectedHecomCliente } from "@/lib/hecom/selected-cliente.server";
import { answerSupportQuestion, isSupportBotEnabled } from "@/lib/support-bot/llm.server";
import {
  ADVISOR_WHATSAPP_DISPLAY,
  askedForHumanBefore,
  countUserMessages,
  looksLikeSoftwareIssue,
  sanitizeTurns,
  shouldOfferHuman,
  wantsHuman,
  type ContactKind,
} from "@/lib/support-bot/policy";

export const runtime = "nodejs";
export const maxDuration = 60;

const respond = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

// Límite por usuario (por instancia del servidor): frena abuso y gasto de IA.
const hits = new Map<string, number[]>();
const WINDOW_MS = 5 * 60_000;
const MAX_PER_WINDOW = 14;
const DAY_MS = 24 * 60 * 60_000;
const MAX_PER_DAY = 120;

function overLimit(userId: string): boolean {
  const now = Date.now();
  const all = (hits.get(userId) ?? []).filter((t) => now - t < DAY_MS);
  const recent = all.filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW || all.length >= MAX_PER_DAY) {
    hits.set(userId, all);
    return true;
  }
  hits.set(userId, [...all, now]);
  return false;
}

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return respond({ error: "Origen no permitido." }, 403);
  }
  const session = await getSession();
  if (!session) return respond({ error: "No autorizado." }, 401);
  if (!hasPermission(session.permissions, "support:read")) return respond({ error: "No autorizado." }, 403);
  if (Number(request.headers.get("content-length") ?? 0) > 32_000) return respond({ error: "Mensaje demasiado largo." }, 413);

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return respond({ error: "Mensaje inválido." }, 400);
  }
  const turns = sanitizeTurns((raw as { messages?: unknown } | null)?.messages);
  const last = turns[turns.length - 1];
  if (!last || last.role !== "user") return respond({ error: "Escribe tu consulta." }, 400);

  const humanNow = wantsHuman(last.content);
  const humanBefore = askedForHumanBefore(turns);
  const userMessageCount = countUserMessages(turns);
  const softwareByText = turns.some((t) => t.role === "user" && looksLikeSoftwareIssue(t.content));
  const contactOf = (software: boolean): ContactKind => (software || softwareByText ? "software" : "asesor");

  if (overLimit(session.id)) {
    return respond({
      reply: `Estás escribiendo muy rápido y necesito un momento. Si es urgente, un asesor te atiende por WhatsApp al ${ADVISOR_WHATSAPP_DISPLAY}.`,
      offerHuman: true,
      contact: contactOf(false),
      degraded: true,
    });
  }

  // Primera vez que pide un asesor: se le pregunta qué necesita para intentar ayudarlo antes.
  if (humanNow && !humanBefore) {
    return respond({
      reply:
        "Entiendo que quieres hablar con un asesor. Cuéntame qué necesitas e intento ayudarte ahora mismo. Si mi ayuda no alcanza, te paso el contacto del asesor.",
      offerHuman: false,
      contact: contactOf(false),
    });
  }
  // Insiste: ya se le preguntó, se le da el contacto sin más vueltas.
  if (humanNow && humanBefore) {
    return respond({
      reply: "Listo, con el botón de abajo hablas directo con el asesor por WhatsApp.",
      offerHuman: true,
      contact: contactOf(false),
    });
  }

  const cliente = await getSelectedHecomCliente(session.id).catch(() => null);
  if (!cliente || !isSupportBotEnabled()) {
    return respond({
      reply: `Ahora no puedo revisar tu cuenta desde aquí. Un asesor te ayuda por WhatsApp al ${ADVISOR_WHATSAPP_DISPLAY}.`,
      offerHuman: true,
      contact: contactOf(false),
      degraded: true,
    });
  }

  try {
    const answer = await answerSupportQuestion(
      { session, clienteId: cliente.id, clienteName: cliente.name },
      turns,
    );
    return respond({
      reply: answer.reply,
      escalated: answer.escalated,
      contact: contactOf(answer.software),
      offerHuman:
        answer.software ||
        shouldOfferHuman({ userMessageCount, humanRequestedBefore: humanBefore, escalated: answer.escalated }),
    });
  } catch (error) {
    console.error("[support-bot] answer_failed", error instanceof Error ? error.message : error);
    return respond({
      reply: `No pude responder ahora. Un asesor te ayuda por WhatsApp al ${ADVISOR_WHATSAPP_DISPLAY}.`,
      offerHuman: true,
      contact: contactOf(false),
      degraded: true,
    });
  }
}
