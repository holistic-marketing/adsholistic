import "server-only";
import { createHecomAdminClient } from "@/lib/hecom/supabase.server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Gerencia administra cuentas TikTok de un cliente sin tocar la base a mano:
 *  - renombrar: cambia el nombre en Hecom y en la plataforma (no toca TikTok).
 *  - mover: pasa la cuenta a otro cliente en Hecom y en la plataforma, para que el
 *    cliente anterior deje de verla y el nuevo la vea (Mis cuentas, Pagos).
 */

const UUID = /^[0-9a-f-]{36}$/i;
const ADVERTISER = /^\d{6,25}$/;

type Actor = { userId: string; email: string };

function cleanId(raw: unknown, label: string, re: RegExp): string {
  const value = String(raw ?? "").trim();
  if (!re.test(value)) throw new Error(`${label} inválido.`);
  return value;
}

export function parseAccountName(raw: unknown): string {
  const name = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (name.length < 3 || name.length > 120) {
    throw new Error("El nombre debe tener entre 3 y 120 caracteres.");
  }
  return name;
}

async function audit(actor: Actor, action: string, entityId: string, metadata: Record<string, unknown>) {
  await createAdminClient()
    .from("audit_logs")
    .insert({
      actor_user_id: actor.userId,
      action,
      entity_type: "hecom_cliente",
      entity_id: entityId,
      metadata: { by: actor.email, ...metadata },
    })
    .then(
      () => undefined,
      () => undefined,
    );
}

/** Busca clientes por nombre para elegir a quién pasarle una cuenta. */
export async function searchClientesForMove(query: string): Promise<Array<{ id: string; name: string }>> {
  const needle = String(query ?? "").replace(/\s+/g, " ").trim().replace(/[%_,()]/g, "");
  if (needle.length < 3) return [];
  const { data, error } = await createHecomAdminClient()
    .from("clientes")
    .select("id,name")
    .ilike("name", `%${needle}%`)
    .order("name", { ascending: true })
    .limit(10);
  if (error) throw new Error("No se pudo buscar clientes en Hecom.");
  return (data ?? []).map((row) => ({ id: String(row.id), name: String(row.name ?? "") }));
}

export async function renameClienteAccount(input: {
  clienteId: string;
  advertiserId: string;
  name: string;
  actor: Actor;
}): Promise<{ name: string }> {
  const clienteId = cleanId(input.clienteId, "Cliente", UUID);
  const advertiserId = cleanId(input.advertiserId, "Cuenta", ADVERTISER);
  const name = parseAccountName(input.name);

  const hecom = createHecomAdminClient();
  const found = await hecom
    .from("cliente_tiktok_cuentas")
    .select("advertiser_name")
    .eq("client_id", clienteId)
    .eq("advertiser_id", advertiserId)
    .maybeSingle<{ advertiser_name: string | null }>();
  if (found.error) throw new Error("No se pudo leer la cuenta en Hecom.");
  if (!found.data) throw new Error("Esa cuenta no pertenece a este cliente.");
  const before = found.data.advertiser_name;

  const updated = await hecom
    .from("cliente_tiktok_cuentas")
    .update({ advertiser_name: name })
    .eq("client_id", clienteId)
    .eq("advertiser_id", advertiserId)
    .select("advertiser_id");
  if (updated.error || !updated.data?.length) throw new Error("Hecom no guardó el nombre.");

  const platform = await createAdminClient()
    .from("ad_accounts")
    .update({ name })
    .eq("external_account_id", advertiserId)
    .eq("metadata->>hecom_cliente_id", clienteId);
  if (platform.error) {
    await hecom
      .from("cliente_tiktok_cuentas")
      .update({ advertiser_name: before })
      .eq("client_id", clienteId)
      .eq("advertiser_id", advertiserId);
    throw new Error("La plataforma no guardó el nombre. No se cambió nada.");
  }

  await audit(input.actor, "hecom.account_rename", clienteId, { advertiserId, from: before, to: name });
  return { name };
}

export async function moveClienteAccount(input: {
  fromClienteId: string;
  toClienteId: string;
  advertiserId: string;
  actor: Actor;
}): Promise<{ toName: string; platformRows: number }> {
  const fromId = cleanId(input.fromClienteId, "Cliente origen", UUID);
  const toId = cleanId(input.toClienteId, "Cliente destino", UUID);
  const advertiserId = cleanId(input.advertiserId, "Cuenta", ADVERTISER);
  if (fromId === toId) throw new Error("La cuenta ya es de ese cliente.");

  const hecom = createHecomAdminClient();
  const [source, target, dup] = await Promise.all([
    hecom
      .from("cliente_tiktok_cuentas")
      .select("id")
      .eq("client_id", fromId)
      .eq("advertiser_id", advertiserId)
      .maybeSingle<{ id: string }>(),
    hecom.from("clientes").select("id,name").eq("id", toId).maybeSingle<{ id: string; name: string }>(),
    hecom
      .from("cliente_tiktok_cuentas")
      .select("id")
      .eq("client_id", toId)
      .eq("advertiser_id", advertiserId)
      .maybeSingle<{ id: string }>(),
  ]);
  if (source.error || target.error || dup.error) throw new Error("No se pudo leer Hecom.");
  if (!source.data) throw new Error("Esa cuenta no pertenece al cliente de origen.");
  if (!target.data) throw new Error("El cliente destino no existe.");
  if (dup.data) throw new Error("El cliente destino ya tiene esa cuenta.");

  const platform = createAdminClient();
  const rows = await platform
    .from("ad_accounts")
    .select("id, organization_id, metadata")
    .eq("external_account_id", advertiserId)
    .eq("metadata->>hecom_cliente_id", fromId);
  if (rows.error) throw new Error("No se pudo leer la plataforma.");
  const platformRows = rows.data ?? [];

  let targetOrgId: string | null = null;
  let targetWalletId: string | null = null;
  if (platformRows.length > 0) {
    const ids = platformRows.map((r) => String(r.id));
    const balances = await platform
      .from("v_ad_account_ledger_balances")
      .select("ad_account_id, available_balance_cents, reserved_balance_cents")
      .in("ad_account_id", ids);
    if (balances.error) throw new Error("No se pudo verificar el saldo de la cartera.");
    const withMoney = (balances.data ?? []).find(
      (b) => Number(b.available_balance_cents) !== 0 || Number(b.reserved_balance_cents) !== 0,
    );
    if (withMoney) {
      throw new Error(
        "La cuenta tiene saldo en la cartera del cliente. Recupéralo a la cartera (Pagos) y luego muévela.",
      );
    }

    const targetOrg = await platform
      .from("ad_accounts")
      .select("organization_id")
      .eq("metadata->>hecom_cliente_id", toId)
      .not("organization_id", "is", null)
      .limit(1)
      .maybeSingle<{ organization_id: string }>();
    targetOrgId = targetOrg.data?.organization_id ?? null;
    if (!targetOrgId) {
      throw new Error(
        `${target.data.name} aún no tiene cartera en la plataforma (nunca ha entrado). Que ingrese una vez y vuelve a mover la cuenta.`,
      );
    }

    // Las cuentas contables de cada cuenta publicitaria cuelgan de una cartera:
    // hay que pasarlas a la cartera USD del destino o "Asignar saldo" falla.
    const wallets = await platform
      .from("wallets")
      .select("id")
      .eq("organization_id", targetOrgId)
      .eq("currency", "USD");
    if (wallets.error) throw new Error("No se pudo leer la cartera del cliente destino.");
    if ((wallets.data ?? []).length !== 1) {
      throw new Error("El cliente destino no tiene una única cartera USD. No se movió nada.");
    }
    targetWalletId = String(wallets.data![0].id);
  }

  const moved = await hecom
    .from("cliente_tiktok_cuentas")
    .update({ client_id: toId })
    .eq("id", source.data.id)
    .eq("client_id", fromId)
    .select("id");
  if (moved.error || !moved.data?.length) throw new Error("Hecom no movió la cuenta.");

  if (platformRows.length > 0 && targetOrgId && targetWalletId) {
    const revert = async () => {
      // Deja todo como estaba para no quedar a medias.
      await hecom.from("cliente_tiktok_cuentas").update({ client_id: fromId }).eq("id", source.data!.id);
      for (const prev of platformRows) {
        await platform
          .from("ad_accounts")
          .update({ organization_id: prev.organization_id, metadata: prev.metadata })
          .eq("id", prev.id);
      }
    };
    const ledgerBackup: { id: string; organization_id: string; wallet_id: string }[] = [];
    for (const row of platformRows) {
      const meta = (row.metadata ?? {}) as Record<string, unknown>;
      const res = await platform
        .from("ad_accounts")
        .update({ organization_id: targetOrgId, metadata: { ...meta, hecom_cliente_id: toId } })
        .eq("id", row.id);
      if (res.error) {
        await revert();
        throw new Error("La plataforma no movió la cuenta. No se cambió nada.");
      }
      const led = await platform
        .from("ledger_accounts")
        .select("id, organization_id, wallet_id")
        .eq("ad_account_id", row.id);
      const upd = led.error
        ? null
        : await platform
            .from("ledger_accounts")
            .update({ organization_id: targetOrgId, wallet_id: targetWalletId })
            .eq("ad_account_id", row.id);
      if (led.error || !upd || upd.error) {
        await revert();
        for (const b of ledgerBackup) {
          await platform
            .from("ledger_accounts")
            .update({ organization_id: b.organization_id, wallet_id: b.wallet_id })
            .eq("id", b.id);
        }
        throw new Error("No se pudo mover la contabilidad de la cuenta. No se cambió nada.");
      }
      ledgerBackup.push(...((led.data ?? []) as typeof ledgerBackup));
    }
  }

  await audit(input.actor, "hecom.account_move", fromId, {
    advertiserId,
    to: toId,
    toName: target.data.name,
    platformRows: platformRows.length,
  });
  return { toName: target.data.name, platformRows: platformRows.length };
}
