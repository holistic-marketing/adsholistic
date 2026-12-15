import "server-only";
import { serverEnv } from "@/lib/env/env.server";
import { getHecomClienteAdAccountsOverview } from "@/lib/hecom/ad-accounts.server";
import { getHecomAdAccountsLiveMetrics } from "@/lib/hecom/ad-account-live.server";
import { listStoredPixelsForCliente } from "@/lib/pixels/tiktok-pixels.server";
import { tiktokRequest } from "@/lib/integrations/tiktok/http.server";
import { createSupportTicket } from "@/services/support.service";
import { notifySupportTicketCreated } from "@/lib/email/email.server";
import { createNotificationBestEffort } from "@/lib/notifications/create-notification.server";
import type { SessionUser } from "@/types/auth";

/**
 * Herramientas del asistente de soporte del CLIENTE.
 *
 * Reglas de seguridad:
 * - El cliente sale SIEMPRE de la sesión del servidor (BotContext), nunca de lo que
 *   escriba el cliente ni de lo que decida el modelo: las herramientas no reciben
 *   ningún id de cliente.
 * - Son de solo lectura, salvo avisar_a_soporte (crea un ticket con lo que el cliente contó).
 * - Las cuentas publicitarias se eligen por nombre y solo entre las del propio cliente.
 */

export type BotContext = {
  session: SessionUser;
  clienteId: string;
  clienteName: string;
};

type OwnAccount = {
  advertiserId: string;
  name: string;
  status: string;
  rejectionReason: string | null;
};

const SECONDARY_STATUS_HINTS: Record<string, string> = {
  ADGROUP_STATUS_BALANCE_EXCEED: "Sin saldo suficiente en la cuenta",
  ADGROUP_STATUS_CAMPAIGN_EXCEED: "La campaña llegó a su presupuesto",
  ADGROUP_STATUS_BUDGET_EXCEED: "El grupo llegó a su presupuesto diario",
  ADGROUP_STATUS_AUDIT: "En revisión de TikTok",
  ADGROUP_STATUS_AUDIT_DENY: "Rechazado por TikTok",
  ADGROUP_STATUS_REAUDIT: "En nueva revisión de TikTok",
  ADGROUP_STATUS_NOT_START: "Aún no empieza (programado)",
  ADGROUP_STATUS_TIME_DONE: "Terminó su fecha",
  ADGROUP_STATUS_CAMPAIGN_DISABLE: "La campaña está desactivada",
  ADGROUP_STATUS_DISABLE: "Desactivado",
  ADGROUP_STATUS_DELIVERY_OK: "Entregando con normalidad",
  ADGROUP_STATUS_ADVERTISER_AUDIT_DENY: "La cuenta publicitaria está en revisión o rechazada",
  ADGROUP_STATUS_ADVERTISER_CONTRACT_PENDING: "La cuenta tiene un contrato pendiente en TikTok",
  ADGROUP_STATUS_ADVERTISER_ACCOUNT_BLOCKED: "La cuenta publicitaria está bloqueada",
};

const PLACEMENT_LABELS: Record<string, string> = {
  PLACEMENT_TIKTOK: "TikTok",
  PLACEMENT_PANGLE: "Pangle (red de aplicaciones aliadas)",
  PLACEMENT_GLOBAL_APP_BUNDLE: "Global App Bundle",
};

function money(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

async function ownAccounts(ctx: BotContext): Promise<OwnAccount[]> {
  const overview = await getHecomClienteAdAccountsOverview(ctx.clienteId, "fast");
  const seen = new Set<string>();
  const out: OwnAccount[] = [];
  for (const account of overview.accounts) {
    const advertiserId = account.externalAccountId?.trim();
    if (!advertiserId || seen.has(advertiserId)) continue;
    seen.add(advertiserId);
    out.push({
      advertiserId,
      name: account.name,
      status: account.status,
      rejectionReason: account.tiktokRejectionReason ?? null,
    });
  }
  return out;
}

const STATUS_TEXT: Record<string, string> = {
  active: "Activa",
  disabled: "Suspendida o deshabilitada en TikTok",
  pending: "Pendiente de configuración",
};

export async function misCuentas(ctx: BotContext) {
  const [accounts, live] = await Promise.all([
    ownAccounts(ctx),
    getHecomAdAccountsLiveMetrics(ctx.clienteId, "fast").catch(() => null),
  ]);
  const liveById = new Map((live?.accounts ?? []).map((row) => [row.advertiserId, row]));
  return {
    cuentas: accounts.map((account) => {
      const metrics = liveById.get(account.advertiserId);
      return {
        nombre: account.name,
        estado: STATUS_TEXT[account.status] ?? account.status,
        motivo_de_tiktok: account.rejectionReason,
        saldo_usd: money(metrics?.displayBalanceUsd ?? metrics?.balanceUsd),
        gastado_hoy_usd: money(metrics?.spendTodayUsd),
        saldo_en_vivo: Boolean(metrics && !metrics.error),
      };
    }),
    nota: "El saldo es el que TikTok muestra ahora. Si una cuenta no trae saldo, no se pudo consultar en este momento.",
  };
}

export async function misPixeles(ctx: BotContext) {
  const [accounts, pixels] = await Promise.all([
    ownAccounts(ctx),
    listStoredPixelsForCliente({
      organizationId: ctx.session.organizationId ?? "",
      hecomClienteId: ctx.clienteId,
    }),
  ]);
  const nameById = new Map(accounts.map((a) => [a.advertiserId, a.name]));
  return {
    pixeles: pixels.map((pixel) => ({
      nombre: pixel.name,
      codigo: pixel.pixelCode,
      cuenta: nameById.get(pixel.advertiserId) ?? null,
      estado: pixel.status,
    })),
    nota: pixels.length
      ? "Son los píxeles registrados en la plataforma para este cliente."
      : "Este cliente no tiene píxeles registrados en la plataforma. Se crean desde la sección Píxeles.",
  };
}

type TikTokList = { list?: Array<Record<string, unknown>> };

export async function misCampanas(ctx: BotContext, args: { cuenta?: string }) {
  const accounts = await ownAccounts(ctx);
  if (!accounts.length) return { error: "Este cliente no tiene cuentas publicitarias." };

  const wanted = fold(String(args.cuenta ?? "")).trim();
  let target: OwnAccount | undefined;
  if (wanted) target = accounts.find((a) => fold(a.name).includes(wanted));
  else if (accounts.length === 1) target = accounts[0];
  if (!target) {
    return {
      error: wanted ? "No encontré esa cuenta entre las del cliente." : "Hay varias cuentas: pregunta de cuál.",
      cuentas_disponibles: accounts.map((a) => a.name),
    };
  }

  const token = serverEnv.tiktokAccessToken;
  if (!token) return { error: "No se pudo consultar TikTok en este momento." };

  const [campaigns, groups] = await Promise.all([
    tiktokRequest<TikTokList>({
      path: "/campaign/get/",
      accessToken: token,
      query: { advertiser_id: target.advertiserId, page: 1, page_size: 10 },
    }),
    tiktokRequest<TikTokList>({
      path: "/adgroup/get/",
      accessToken: token,
      query: { advertiser_id: target.advertiserId, page: 1, page_size: 20 },
    }),
  ]);

  const groupsByCampaign = new Map<string, Array<Record<string, unknown>>>();
  for (const group of groups.list ?? []) {
    const key = String(group.campaign_id ?? "");
    groupsByCampaign.set(key, [...(groupsByCampaign.get(key) ?? []), group]);
  }

  return {
    cuenta: target.name,
    campanas: (campaigns.list ?? []).slice(0, 8).map((campaign) => ({
      nombre: String(campaign.campaign_name ?? ""),
      objetivo: String(campaign.objective_type ?? ""),
      encendida: campaign.operation_status === "ENABLE",
      creada: String(campaign.create_time ?? ""),
      grupos: (groupsByCampaign.get(String(campaign.campaign_id ?? "")) ?? []).slice(0, 5).map((group) => {
        const placements = Array.isArray(group.placements) ? (group.placements as string[]) : [];
        const secondary = String(group.secondary_status ?? "");
        return {
          nombre: String(group.adgroup_name ?? ""),
          estado: SECONDARY_STATUS_HINTS[secondary] ?? secondary,
          lugares:
            group.placement_type === "PLACEMENT_TYPE_AUTOMATIC"
              ? "Automático (TikTok decide)"
              : placements.map((p) => PLACEMENT_LABELS[p] ?? p),
          objetivo_de_optimizacion: String(group.optimization_goal ?? ""),
        };
      }),
    })),
  };
}

const ticketGuard = new Map<string, number[]>();
const TICKET_WINDOW_MS = 60 * 60_000;
const TICKET_MAX_PER_WINDOW = 3;

export async function avisarASoporte(ctx: BotContext, args: { asunto?: string; resumen?: string }) {
  const subject = `[Asistente IA] ${String(args.asunto ?? "Consulta de cliente").trim().slice(0, 90)}`;
  const summary = String(args.resumen ?? "").trim().slice(0, 1500);
  if (!summary) return { error: "Falta el resumen del problema." };

  const now = Date.now();
  const recent = (ticketGuard.get(ctx.session.id) ?? []).filter((t) => now - t < TICKET_WINDOW_MS);
  if (recent.length >= TICKET_MAX_PER_WINDOW) {
    return { ok: true, ya_avisado: true, nota: "Ya se avisó al equipo hace poco; lo están revisando." };
  }
  ticketGuard.set(ctx.session.id, [...recent, now]);

  const message = [`Cliente: ${ctx.clienteName}`, `Correo: ${ctx.session.email}`, "", summary, "", "Creado por el asistente de soporte con IA."].join("\n");
  const { ticketId } = await createSupportTicket(ctx.session, { subject, message });

  await notifySupportTicketCreated({
    requesterEmail: ctx.session.email,
    organizationId: ctx.session.organizationId,
    userId: ctx.session.id,
    ticketId,
    subject,
  }).catch((error) => console.error("[support-bot] no se pudo enviar el correo del ticket", error));
  if (ctx.session.organizationId) {
    await createNotificationBestEffort({
      organizationId: ctx.session.organizationId,
      title: "Nuevo ticket de soporte",
      body: subject,
      type: "support_ticket_created",
      data: { ticket_id: ticketId, url: "/support" },
    });
  }
  return { ok: true, ticket: ticketId.slice(0, 8), nota: "El equipo de soporte ya tiene el aviso." };
}

export const SUPPORT_BOT_TOOLS = [
  {
    type: "function" as const,
    function: {
      name: "mis_cuentas",
      description:
        "Cuentas publicitarias del cliente con su estado, saldo actual en TikTok y gasto de hoy. Úsala para saldo, cuentas suspendidas o rechazadas.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "mis_pixeles",
      description: "Píxeles de TikTok del cliente y a qué cuenta están vinculados.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "mis_campanas",
      description:
        "Campañas y grupos de anuncios recientes de una cuenta del cliente: si están encendidas, su estado (sin saldo, en revisión, rechazado...) y en qué lugares salen los anuncios.",
      parameters: {
        type: "object",
        properties: {
          cuenta: {
            type: "string",
            description: "Parte del nombre de la cuenta (ej. '201.0'). Opcional si el cliente tiene una sola cuenta.",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "avisar_a_soporte",
      description:
        "Crea un aviso para el equipo humano de soporte con el problema del cliente. Solo para saldo que no llegó, pagos, apelaciones de cuentas suspendidas o lo que no puedes resolver.",
      parameters: {
        type: "object",
        properties: {
          asunto: { type: "string", description: "Título corto del problema." },
          resumen: {
            type: "string",
            description: "Qué pasó, qué cuenta o pago, y lo que ya se comprobó con las herramientas.",
          },
        },
        required: ["asunto", "resumen"],
        additionalProperties: false,
      },
    },
  },
];

export const SUPPORT_BOT_TOOL_NAMES = SUPPORT_BOT_TOOLS.map((t) => t.function.name);

export async function runSupportBotTool(ctx: BotContext, name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "mis_cuentas":
      return misCuentas(ctx);
    case "mis_pixeles":
      return misPixeles(ctx);
    case "mis_campanas":
      return misCampanas(ctx, { cuenta: typeof args.cuenta === "string" ? args.cuenta : undefined });
    case "avisar_a_soporte":
      return avisarASoporte(ctx, {
        asunto: typeof args.asunto === "string" ? args.asunto : undefined,
        resumen: typeof args.resumen === "string" ? args.resumen : undefined,
      });
    default:
      return { error: "Herramienta desconocida." };
  }
}
