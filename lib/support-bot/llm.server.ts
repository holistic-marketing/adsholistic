import "server-only";
import { serverEnv } from "@/lib/env/env.server";
import { todayYmdInTz } from "@/lib/hecom/gasto-date";
import { splitContactMarker, type BotTurn } from "./policy";
import { supportBotSystemPrompt } from "./prompt";
import { SUPPORT_BOT_TOOLS, runSupportBotTool, type BotContext } from "./tools.server";

const MAX_ROUNDS = 4;
const TIMEOUT_MS = 35_000;

type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type ChatMessage =
  | { role: "system" | "user" | "assistant"; content: string }
  | { role: "assistant"; content: string | null; tool_calls: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** Texto plano aunque el modelo use markdown (negritas, títulos, guiones). */
function plainText(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[ \t]*[-*]\s+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function isSupportBotEnabled(): boolean {
  return Boolean(serverEnv.openAiApiKey.trim()) && process.env.SUPPORT_BOT !== "off";
}

async function callModel(messages: ChatMessage[], signal: AbortSignal) {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${serverEnv.openAiApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: process.env.SUPPORT_BOT_MODEL?.trim() || process.env.OPENAI_ASSISTANT_MODEL?.trim() || serverEnv.openAiVisionModel,
      temperature: 0.3,
      max_tokens: 700,
      messages,
      tools: SUPPORT_BOT_TOOLS,
      tool_choice: "auto",
    }),
    signal,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`OpenAI ${response.status}: ${text.slice(0, 160)}`);
  }
  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
  };
  return json.choices?.[0]?.message ?? {};
}

export type SupportBotAnswer = {
  reply: string;
  /** El modelo creó un aviso para el equipo humano. */
  escalated: boolean;
  /** El modelo marcó el problema como fallo de la plataforma. */
  software: boolean;
  tools: string[];
};

export async function answerSupportQuestion(ctx: BotContext, turns: BotTurn[]): Promise<SupportBotAnswer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const used: string[] = [];
  let escalated = false;
  try {
    const messages: ChatMessage[] = [
      {
        role: "system",
        content: supportBotSystemPrompt({
          clienteName: ctx.clienteName,
          todayLima: todayYmdInTz("America/Lima"),
        }),
      },
      ...turns.map((turn) => ({ role: turn.role, content: turn.content }) as ChatMessage),
    ];

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const message = await callModel(messages, controller.signal);
      const calls = message.tool_calls ?? [];
      if (!calls.length) {
        const { text, software } = splitContactMarker(plainText(String(message.content ?? "")));
        return {
          reply: text || "No pude armar una respuesta. ¿Me lo cuentas con otras palabras?",
          escalated,
          software,
          tools: used,
        };
      }
      messages.push({ role: "assistant", content: message.content ?? null, tool_calls: calls });
      const results = await Promise.all(
        calls.map(async (call) => {
          used.push(call.function.name);
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
          } catch {
            args = {};
          }
          const result = await runSupportBotTool(ctx, call.function.name, args).catch((error: unknown) => {
            console.error("[support-bot] tool_failed", call.function.name, error instanceof Error ? error.message : error);
            return { error: "No se pudo consultar ahora mismo." };
          });
          if (call.function.name === "avisar_a_soporte" && (result as { ok?: boolean }).ok) escalated = true;
          return { id: call.id, content: JSON.stringify(result).slice(0, 12_000) };
        }),
      );
      for (const r of results) messages.push({ role: "tool", tool_call_id: r.id, content: r.content });
    }
    return {
      reply: "Esto necesita revisión de una persona. Escríbenos por WhatsApp y te ayudamos enseguida.",
      escalated: true,
      software: false,
      tools: used,
    };
  } finally {
    clearTimeout(timer);
  }
}
