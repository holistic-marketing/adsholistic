import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session.server";
import { findHecomClientesByEmail } from "@/lib/hecom/clientes.server";
import { getActingAsCliente } from "@/lib/hecom/selected-cliente.server";
import { buscarClientes } from "@/lib/ops/assistant-tools.server";
import { findAccountsByIds, findClientesByPanelEmail, listFreeAccounts, loadBotCliente, searchAccounts } from "@/lib/ops/support-bot/accounts.server";
import type { BotActor } from "@/lib/ops/support-bot/execute.server";
import { interpretMessage } from "@/lib/ops/support-bot/interpret.server";
import { BATCH_MAX, BLOCKED_MESSAGE, BotError, parseBotInput } from "@/lib/ops/support-bot/policy";
import {
  cancelAction,
  confirmAction,
  decideAction,
  listActions,
  prepareAction,
} from "@/lib/ops/support-bot/service.server";
import { resolvePaymentsFundingCapabilities } from "@/lib/payments/funding-roles.server";

export const runtime = "nodejs";
// Mover saldo espera a que TikTok confirme; un corte a la mitad deja la acción "por revisar".
export const maxDuration = 300;

const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Solo la propia web: corta pedidos lanzados desde otra página con la sesión abierta. */
function isSameOrigin(request: Request): boolean {
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return Boolean(host) && new URL(request.headers.get("origin") ?? "").host === host;
  } catch {
    return false;
  }
}

async function requireStaff(): Promise<BotActor> {
  const session = await getSession();
  if (!session) throw new BotError("Inicia sesión de nuevo.", 401);
  if (session.profileStatus !== "active") throw new BotError("Solo gerencia.", 403);
  const funding = await resolvePaymentsFundingCapabilities({ email: session.email, role: session.role });
  if (!funding.isStaff && !funding.isSuperAdmin) throw new BotError("Solo gerencia.", 403);
  // Viendo el panel como un cliente no se opera: es fácil confundirse de cuenta.
  if (await getActingAsCliente(session.id)) throw new BotError("Sal de la vista de cliente para usar el bot.", 403);
  return {
    id: session.id,
    email: session.email,
    organizationId: session.organizationId || null,
    isSuperAdmin: funding.isSuperAdmin,
  };
}

function uuid(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f-]{36}$/i.test(value)) throw new BotError("Acción no válida.");
  return value;
}

async function readBody(request: Request): Promise<{ body: Record<string, unknown>; file: File | null }> {
  if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    const body = JSON.parse(String(form.get("data") ?? "{}")) as unknown;
    if (!body || typeof body !== "object") throw new BotError("Solicitud no válida.");
    return { body: body as Record<string, unknown>, file: file instanceof File ? file : null };
  }
  const body = (await request.json()) as unknown;
  if (!body || typeof body !== "object") throw new BotError("Solicitud no válida.");
  return { body: body as Record<string, unknown>, file: null };
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return reply({ error: "Origen de solicitud no permitido." }, 403);
  }
  try {
    const actor = await requireStaff();
    let parsed;
    try {
      parsed = await readBody(request);
    } catch (error) {
      if (error instanceof BotError) throw error;
      throw new BotError("Solicitud no válida.");
    }
    const { body, file } = parsed;

    switch (body.op) {
      case "list":
        return reply({ userId: actor.id, isSuperAdmin: actor.isSuperAdmin, ...(await listActions(actor)) });

      case "interpret": {
        const message = typeof body.message === "string" ? body.message.trim().slice(0, 500) : "";
        if (!message) throw new BotError("Escribe qué necesitas.");
        const draft = await interpretMessage(message);
        if (!draft) {
          console.info("[support-bot] pedido bloqueado", { actorId: actor.id });
          return reply({ blocked: true, message: BLOCKED_MESSAGE });
        }
        return reply({ draft });
      }

      case "search": {
        const query = String(body.query ?? "").trim().slice(0, 120);
        // Un correo completo se busca exacto y en vivo: vale también para clientes recién creados.
        if (/^\S+@\S+\.\S+$/.test(query)) {
          const clientes = (await findHecomClientesByEmail(query)).filter((c) => !/^\[DUP\]/i.test(c.name));
          const detail = query.toLowerCase();
          if (clientes.length) return reply({ clientes: clientes.map((c) => ({ id: c.id, name: c.name, detail })) });
          // Puede entrar al panel con un correo distinto al de su ficha.
          const panel = await findClientesByPanelEmail(query);
          return reply({ clientes: panel.clientes.map((c) => ({ ...c, detail })), panelUser: panel.panelUser });
        }
        const found = await buscarClientes({ texto: query });
        return reply({
          clientes: (found.coincidencias ?? []).map((c) => ({ id: c.cliente_id, name: c.nombre })),
        });
      }

      case "cuentas": {
        if (Array.isArray(body.ids)) {
          const ids = [...new Set(body.ids.map(String))].filter((id) => /^\d{10,25}$/.test(id)).slice(0, BATCH_MAX);
          return reply({ cuentas: ids.length ? await findAccountsByIds(ids) : [] });
        }
        const query = String(body.query ?? "").trim().slice(0, 100);
        return reply({ cuentas: query.length < 3 ? [] : await searchAccounts(query) });
      }

      case "libres":
        return reply(await listFreeAccounts());

      case "cliente": {
        const cliente = await loadBotCliente(uuid(body.clienteId));
        return reply({
          cliente: {
            id: cliente.id,
            name: cliente.name,
            hasWallet: Boolean(cliente.organizationId),
            walletCents: cliente.walletCents,
            blocked: cliente.blocked,
            accounts: cliente.accounts.map((a) => ({
              advertiserId: a.advertiserId,
              name: a.name,
              bmBucket: a.bmBucket,
              disabled: a.disabled,
              blocked: a.blocked,
              balanceCents: a.balanceCents,
            })),
          },
        });
      }

      case "prepare":
        return reply({ action: await prepareAction(parseBotInput(body), actor, file) });
      case "confirm":
        return reply({ action: await confirmAction(uuid(body.id), actor, body.confirmed === true) });
      case "cancel":
        return reply({ action: await cancelAction(uuid(body.id), actor) });
      case "approve":
        return reply({ action: await decideAction(uuid(body.id), actor, true) });
      case "reject":
        return reply({ action: await decideAction(uuid(body.id), actor, false) });
      default:
        throw new BotError(BLOCKED_MESSAGE, 403);
    }
  } catch (error) {
    if (error instanceof BotError) return reply({ error: error.message }, error.status);
    console.error("[support-bot] error inesperado", error);
    return reply({ error: "Algo falló de nuestro lado. Revisa «Últimas acciones» antes de repetir." }, 500);
  }
}
