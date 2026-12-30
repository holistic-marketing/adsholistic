import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { serverEnv } from "@/lib/env/env.server";
import { sendTransactionalEmail } from "@/lib/email/email.server";
import { wrapHolisticEmail } from "@/lib/email/templates/layout";
import {
  BotPartialError,
  executeBotAction,
  friendlyBotError,
  type BotActor,
  type BotPayload,
} from "@/lib/ops/support-bot/execute.server";
import { prepareBotAction } from "@/lib/ops/support-bot/prepare.server";
import { listPaymentsSuperAdminEmails } from "@/lib/payments/funding-roles.server";
import { voucherSignedUrl } from "@/lib/ops/support-bot/voucher.server";
import {
  BotError,
  type BotActionView,
  type BotInput,
  type BotKind,
  type BotResult,
  type BotStatus,
  type BotSummary,
} from "@/lib/ops/support-bot/policy";

/** Ciclo de una acción: preparar → confirmar → (aprobar) → ejecutar una sola vez. */

const PREPARED_TTL_MS = 15 * 60_000;
const APPROVAL_TTL_MS = 24 * 60 * 60_000;
/** Pasado esto, una acción "en curso" se cortó: hay que revisarla, no repetirla. */
const STUCK_MS = 6 * 60_000;

type ActionRow = {
  id: string;
  kind: BotKind;
  status: BotStatus;
  actor_user_id: string | null;
  actor_email: string;
  cliente_id: string;
  cliente_name: string;
  target_cliente_id: string | null;
  target_cliente_name: string | null;
  amount_cents: number | null;
  payload: BotPayload;
  summary: BotSummary;
  approval_reasons: string[];
  result: BotResult | null;
  error: string | null;
  expires_at: string;
  started_at: string | null;
  created_at: string;
};

const SELECT =
  "id,kind,status,actor_user_id,actor_email,cliente_id,cliente_name,target_cliente_id,target_cliente_name,amount_cents,payload,summary,approval_reasons,result,error,expires_at,started_at,created_at";

type DbError = { code?: string; message: string };

function dbError(error: DbError): BotError {
  if (error.code === "42P01" || error.code === "PGRST205") {
    return new BotError("El bot todavía no está activado.", 503);
  }
  if (error.code === "23505") {
    return new BotError("Bloqueado: ese comprobante ya está en otra recarga del bot.", 409);
  }
  console.error("[support-bot] base de datos", error);
  return new BotError("No se pudo guardar la acción. Inténtalo de nuevo.", 500);
}

const table = () => createAdminClient().from("ops_bot_actions");

function toView(row: ActionRow): BotActionView {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    clienteName: row.target_cliente_name ? `${row.cliente_name} → ${row.target_cliente_name}` : row.cliente_name,
    actorEmail: row.actor_email,
    amountCents: row.amount_cents == null ? null : Number(row.amount_cents),
    approvalReasons: row.approval_reasons ?? [],
    summary: row.summary,
    result: row.result ? { message: row.result.message, steps: row.result.steps, notes: row.result.notes } : null,
    error: row.error,
    createdAt: row.created_at,
    stuck:
      row.status === "executing" &&
      Boolean(row.started_at) &&
      Date.now() - new Date(row.started_at!).getTime() > STUCK_MS,
  };
}

async function audit(row: ActionRow, event: string, actor: BotActor, extra: Record<string, unknown> = {}) {
  const { error } = await createAdminClient().from("audit_logs").insert({
    organization_id: actor.organizationId,
    actor_user_id: actor.id,
    action: `ops_bot.${event}`,
    entity_type: "ops_bot_action",
    entity_id: row.id,
    metadata: {
      kind: row.kind,
      cliente_id: row.cliente_id,
      target_cliente_id: row.target_cliente_id,
      amount_cents: row.amount_cents,
      requested_by: row.actor_email,
      ...extra,
    },
  });
  if (error) console.error("[support-bot] auditoría falló", error.message);
}

export async function prepareAction(input: BotInput, actor: BotActor, file: File | null): Promise<BotActionView> {
  // Falla antes de subir nada si la tabla no existe.
  const probe = await table().select("id").limit(1);
  if (probe.error) throw dbError(probe.error);

  const prepared = await prepareBotAction(input, actor.id, file);
  // El super admin no se pide aprobación a sí mismo.
  const approvals = actor.isSuperAdmin ? [] : prepared.approvals;
  const summary = { ...prepared.summary, warnings: [...prepared.summary.warnings] };
  if (actor.isSuperAdmin) summary.warnings.unshift(...prepared.approvals);

  let same = table().select("id").eq("kind", input.kind).eq("cliente_id", prepared.cliente.id);
  // Varias cuentas del mismo cliente seguidas es normal: solo se avisa si es la misma cuenta.
  if (prepared.amountCents == null || input.kind === "recuperar") {
    same = same.contains("payload", { input: { fromAdvertiserId: input.fromAdvertiserId, toAdvertiserId: input.toAdvertiserId } });
  }
  const { data: recent } = await same
    .in("status", ["executing", "succeeded", "partial", "pending_approval"])
    .gte("created_at", new Date(Date.now() - 30 * 60_000).toISOString())
    .limit(1);
  if (recent?.length) {
    summary.warnings.unshift("Ya se hizo esta misma acción para este cliente en la última media hora. Revisa que no sea repetida.");
  }

  const { data, error } = await table()
    .insert({
      kind: input.kind,
      status: "prepared",
      actor_user_id: actor.id,
      actor_email: actor.email,
      cliente_id: prepared.cliente.id,
      cliente_name: prepared.cliente.name,
      target_cliente_id: prepared.target?.id ?? null,
      target_cliente_name: prepared.target?.name ?? null,
      amount_cents: prepared.amountCents,
      payload: prepared.payload,
      summary,
      approval_reasons: approvals,
      voucher_hash: prepared.payload.voucher?.hash ?? null,
      voucher_operation_code: prepared.payload.voucher?.operationCode ?? null,
      expires_at: new Date(Date.now() + PREPARED_TTL_MS).toISOString(),
    })
    .select(SELECT)
    .single<ActionRow>();
  if (error || !data) throw dbError(error ?? { message: "sin fila" });
  return toView(data);
}

async function loadAction(id: string): Promise<ActionRow> {
  const { data, error } = await table().select(SELECT).eq("id", id).maybeSingle<ActionRow>();
  if (error) throw dbError(error);
  if (!data) throw new BotError("No encontré esa acción.", 404);
  return data;
}

/** Cambio de estado atómico: si dos personas hacen clic a la vez, solo una gana. */
async function claim(id: string, from: BotStatus, patch: Record<string, unknown>): Promise<ActionRow> {
  const { data, error } = await table()
    .update(patch)
    .eq("id", id)
    .eq("status", from)
    .gt("expires_at", new Date().toISOString())
    .select(SELECT)
    .maybeSingle<ActionRow>();
  if (error) throw dbError(error);
  if (!data) throw new BotError("Esa acción ya se usó o venció. Empieza de nuevo.", 409);
  return data;
}

async function run(row: ActionRow, approver: BotActor): Promise<BotActionView> {
  let patch: Record<string, unknown>;
  try {
    const { result, amountCents, internal } = await executeBotAction({
      id: row.id,
      payload: row.payload,
      requestedBy: { id: row.actor_user_id ?? approver.id, email: row.actor_email },
      approver,
    });
    patch = { status: "succeeded", result: { ...result, internal }, amount_cents: amountCents ?? row.amount_cents };
  } catch (error) {
    console.error("[support-bot] ejecución falló", { id: row.id, kind: row.kind, error });
    const message = friendlyBotError(error);
    patch =
      error instanceof BotPartialError
        ? { status: "partial", error: message, result: { message, steps: error.steps, notes: [] } }
        : { status: "failed", error: message };
  }
  const { data, error } = await table()
    .update({ ...patch, finished_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("status", "executing")
    .select(SELECT)
    .maybeSingle<ActionRow>();
  // El movimiento ya terminó: si el registro falla, se informa igual lo que pasó.
  if (error || !data) console.error("[support-bot] no se guardó el resultado", { id: row.id, error });
  const final = data ?? ({ ...row, ...patch } as ActionRow);
  await audit(final, final.status, approver);
  return toView(final);
}

export async function confirmAction(id: string, actor: BotActor, confirmed: boolean): Promise<BotActionView> {
  const row = await loadAction(id);
  if (row.actor_user_id !== actor.id) throw new BotError("Solo quien preparó la acción puede confirmarla.", 403);
  if (row.summary.mustConfirm && !confirmed) throw new BotError("Marca la casilla de confirmación.");

  if (row.approval_reasons.length > 0 && !actor.isSuperAdmin) {
    const pending = await claim(id, "prepared", {
      status: "pending_approval",
      expires_at: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
    });
    await audit(pending, "requested", actor, { reasons: pending.approval_reasons });
    await notifySuperAdmins(pending);
    return toView(pending);
  }
  const started = await claim(id, "prepared", { status: "executing", started_at: new Date().toISOString() });
  return run(started, actor);
}

export async function cancelAction(id: string, actor: BotActor): Promise<BotActionView> {
  const row = await loadAction(id);
  if (row.actor_user_id !== actor.id && !actor.isSuperAdmin) throw new BotError("Esa acción no es tuya.", 403);
  if (row.status !== "prepared" && row.status !== "pending_approval") {
    throw new BotError("Esa acción ya no se puede cancelar.", 409);
  }
  return toView(await claim(id, row.status, { status: "cancelled", finished_at: new Date().toISOString() }));
}

export async function decideAction(id: string, actor: BotActor, approve: boolean): Promise<BotActionView> {
  if (!actor.isSuperAdmin) throw new BotError("Solo un super admin puede aprobar o rechazar.", 403);
  const now = new Date().toISOString();
  const decision = { decided_by: actor.id, decided_email: actor.email, decided_at: now };
  if (!approve) {
    const rejected = await claim(id, "pending_approval", { ...decision, status: "rejected", finished_at: now });
    await audit(rejected, "rejected", actor);
    return toView(rejected);
  }
  return run(await claim(id, "pending_approval", { ...decision, status: "executing", started_at: now }), actor);
}

/** Pendientes (todas para el super admin, las propias para el resto) y lo último que se hizo. */
export async function listActions(actor: BotActor): Promise<{ pending: BotActionView[]; recent: BotActionView[] }> {
  let pendingQuery = table()
    .select(SELECT)
    .eq("status", "pending_approval")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: true })
    .limit(20);
  let recentQuery = table()
    .select(SELECT)
    .in("status", ["executing", "succeeded", "partial", "failed", "rejected"])
    .order("created_at", { ascending: false })
    .limit(8);
  if (!actor.isSuperAdmin) {
    pendingQuery = pendingQuery.eq("actor_user_id", actor.id);
    recentQuery = recentQuery.eq("actor_user_id", actor.id);
  }
  const [pending, recent] = await Promise.all([
    pendingQuery.returns<ActionRow[]>(),
    recentQuery.returns<ActionRow[]>(),
  ]);
  if (pending.error) throw dbError(pending.error);
  if (recent.error) throw dbError(recent.error);
  return {
    pending: await Promise.all(
      (pending.data ?? []).map(async (row) => ({
        ...toView(row),
        voucherUrl: row.payload.voucher ? await voucherSignedUrl(row.payload.voucher.path) : null,
      })),
    ),
    recent: (recent.data ?? []).map(toView),
  };
}

async function notifySuperAdmins(row: ActionRow): Promise<void> {
  const to = listPaymentsSuperAdminEmails();
  if (!to.length) return;
  const escape = (value: string) =>
    value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const lines = [
    `<strong>${escape(row.actor_email)}</strong> pidió: ${escape(row.summary.title)}.`,
    ...row.summary.rows.map((r) => `${escape(r.label)}: <strong>${escape(r.value)}</strong>`),
    `Necesita tu aprobación porque: ${row.approval_reasons.map(escape).join(" ")}`,
    "Vence en 24 horas.",
  ];
  try {
    const { html } = wrapHolisticEmail({
      title: "El bot de soporte necesita tu aprobación",
      preview: `${row.summary.title} · ${row.cliente_name}`,
      bodyHtml: lines.map((l) => `<p style="margin:0 0 8px">${l}</p>`).join(""),
      ctaLabel: "Abrir el panel",
      ctaUrl: `${serverEnv.appUrl.replace(/\/$/, "")}/overview`,
    });
    await sendTransactionalEmail({
      to,
      subject: `Por aprobar: ${row.summary.title} · ${row.cliente_name}`,
      html,
      templateKey: "ops_bot_pending_approval",
      idempotencyKey: `ops-bot-pending:${row.id}`,
    });
  } catch (error) {
    console.error("[support-bot] aviso de aprobación falló", error);
  }
}
