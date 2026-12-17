import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Registro de lo que pasa en el asistente de soporte, para medir si resuelve o no.
 * Es "mejor esfuerzo": si falla (o la tabla aún no existe) el chat sigue funcionando.
 */

export type BotOutcome = "answered" | "asked_advisor" | "advisor_given" | "escalated" | "degraded" | "error";

export type BotTurnLog = {
  conversationId: string;
  turnIndex: number;
  userId: string;
  organizationId: string | null;
  clienteId: string | null;
  clienteName: string | null;
  userText: string;
  botReply: string;
  tools?: string[];
  outcome: BotOutcome;
  offerHuman: boolean;
  contact: string;
  ticketCreated?: boolean;
  latencyMs?: number;
};

export function cleanConversationId(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  return /^[A-Za-z0-9_-]{8,64}$/.test(value) ? value : "sin-id";
}

/** Guarda el intercambio y devuelve su id (para que el cliente pueda calificarlo). */
export async function logBotTurn(turn: BotTurnLog): Promise<string | null> {
  try {
    const { data, error } = await createAdminClient()
      .from("support_bot_turns")
      .insert({
        conversation_id: turn.conversationId,
        turn_index: turn.turnIndex,
        user_id: turn.userId,
        organization_id: turn.organizationId,
        hecom_cliente_id: turn.clienteId,
        cliente_name: turn.clienteName,
        user_text: turn.userText.slice(0, 1000),
        bot_reply: turn.botReply.slice(0, 3000),
        tools: turn.tools ?? [],
        outcome: turn.outcome,
        offer_human: turn.offerHuman,
        contact: turn.contact,
        ticket_created: Boolean(turn.ticketCreated),
        latency_ms: turn.latencyMs ?? null,
      })
      .select("id")
      .single();
    if (error) {
      console.warn("[support-bot] log_failed", error.message);
      return null;
    }
    return (data as { id: string }).id;
  } catch (error) {
    console.warn("[support-bot] log_failed", error instanceof Error ? error.message : error);
    return null;
  }
}

/** El cliente marca si la respuesta le ayudó. Solo puede calificar sus propios intercambios. */
export async function rateBotTurn(input: { turnId: string; userId: string; helpful: boolean }): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient()
      .from("support_bot_turns")
      .update({ helpful: input.helpful, helpful_at: new Date().toISOString() })
      .eq("id", input.turnId)
      .eq("user_id", input.userId)
      .select("id");
    if (error) {
      console.warn("[support-bot] rate_failed", error.message);
      return false;
    }
    return (data ?? []).length > 0;
  } catch {
    return false;
  }
}
