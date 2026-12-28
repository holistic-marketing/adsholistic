import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session.server";
import { userIsAllowedAdmin } from "@/lib/admin/allowlist";
import { sessionIsGerente } from "@/lib/auth/tester-dashboard-mode.server";
import {
  resolveHecomClientesForEmail,
} from "@/lib/auth/hecom-otp.server";
import { getHecomSupabaseConfig } from "@/lib/hecom/supabase.server";
import {
  listHecomClientes,
  listHecomClientesBrief,
  resolveHecomBillingModality,
} from "@/lib/hecom/clientes.server";

export const dynamic = "force-dynamic";

/**
 * La lista de gerencia es la misma para todo el equipo: se guarda 30 s en la
 * instancia para que volver a /clientes sea instantáneo. Un cliente nuevo
 * aparece como mucho medio minuto después.
 */
const STAFF_LIST_TTL_MS = 30_000;
let staffListCache: {
  at: number;
  value: Promise<Awaited<ReturnType<typeof listHecomClientes>>>;
} | null = null;

function listStaffClientes() {
  if (staffListCache && Date.now() - staffListCache.at < STAFF_LIST_TTL_MS) {
    return staffListCache.value;
  }
  // Gerencia ve todos los clientes de Hecom (usen o no AdsHolistic) para poder
  // recargarles y revisar sus cuentas, como antes del 03/11.
  const value = listHecomClientes();
  const entry = { at: Date.now(), value };
  staffListCache = entry;
  // Si falla, no se guarda: el siguiente intento vuelve a consultar.
  value.catch(() => {
    if (staffListCache === entry) staffListCache = null;
  });
  return value;
}

/**
 * Lista los clientes del CRM Hecom Club (todos, para gerencia).
 * Con OTP activo: usuario no-admin solo ve clientes de SU email.
 */
export async function GET(request: Request) {
  const steps: Array<{ step: string; ok: boolean; detail?: string }> = [];

  try {
    const session = await getSession();
    if (!session) {
      steps.push({ step: "session", ok: false, detail: "No autenticado" });
      return NextResponse.json(
        { ok: false, error: "No autenticado", steps },
        { status: 401 },
      );
    }
    steps.push({
      step: "session",
      ok: true,
      detail: `${session.email} / org=${session.organizationId}`,
    });

    const hecomCfg = getHecomSupabaseConfig();
    steps.push({
      step: "hecom_env",
      ok: hecomCfg.configured,
      detail: `url=${hecomCfg.url} serviceRole=${Boolean(hecomCfg.serviceRoleKey)}`,
    });

    const isAdmin = userIsAllowedAdmin({
      id: session.id,
      email: session.email,
    });
    const isStaff = await sessionIsGerente(session.email);

    // «Elige un cliente» del equipo: respuesta corta para que abra al instante.
    if ((isAdmin || isStaff) && new URL(request.url).searchParams.get("brief") === "1") {
      const clients = (await listHecomClientesBrief()).map((c) => ({
        id: c.id,
        name: c.name,
        slug: c.dni || c.id.slice(0, 8),
        contactEmail: c.emails[0] ?? null,
        biz: c.biz,
        tiktokAdvertiserId: c.tiktokAdvertiserId,
      }));
      return NextResponse.json({ ok: true, clients });
    }

    let clientes;
    let source: string;

    if (!isAdmin && !isStaff) {
      clientes = await resolveHecomClientesForEmail(session.email);
      source = "hecom_email_scope";
      steps.push({
        step: "hecom_scope_email",
        ok: true,
        detail: `${clientes.length} cliente(s) para ${session.email}`,
      });
    } else {
      const listed = await listStaffClientes();
      clientes = listed.clientes;
      source = listed.source;
      steps.push({
        step: hecomCfg.configured ? "hecom_clientes_live" : "hecom_clientes_backup",
        ok: true,
        detail: hecomCfg.configured
          ? `${clientes.length} filas en public.clientes`
          : `${clientes.length} filas desde backup${listed.backupPath ? ` (${listed.backupPath})` : ""}`,
      });
    }

    if (!hecomCfg.configured) {
      steps.push({
        step: "hecom_env_hint",
        ok: false,
        detail:
          "Sin HECOM_SUPABASE_SERVICE_ROLE_KEY: usando backup local. Para live, agrega la service role de Hecom en Vercel.",
      });
    }

    const clients = clientes.map((c) => {
      const primaryEmail = c.emails[0] ?? null;
      const tiktokCount =
        c.tiktokAccounts.length || (c.tiktokAdvertiserId ? 1 : 0);

      return {
        id: c.id,
        name: c.name,
        slug: c.dni || c.id.slice(0, 8),
        status: "active",
        contactName: c.name,
        contactEmail: primaryEmail,
        biz: c.biz,
        phones: c.phones,
        avatarUrl: c.avatarUrl,
        walletBalanceCents: 0,
        walletCurrency: "USD",
        adAccountCount: tiktokCount,
        activeMemberCount: c.emails.length || 1,
        tiktokAdvertiserId: c.tiktokAdvertiserId,
        tiktokAccounts: c.tiktokAccounts,
        billingModality: resolveHecomBillingModality(c),
        defaultFee: c.tiktokDefaultFee,
      };
    });

    return NextResponse.json({
      ok: true,
      source,
      count: clients.length,
      clients,
      steps,
      scopedToEmail: !isAdmin && !isStaff,
      note:
        !isAdmin && !isStaff
          ? "Solo clientes vinculados a tu correo en Hecom."
          : "Fuente: Hecom Club CRM. Gastos TikTok usan TIKTOK_ACCESS_TOKEN de agencia + advertiser_id por cliente.",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error desconocido";
    steps.push({ step: "fatal", ok: false, detail: message });
    console.error("[api/clientes]", message, error);
    return NextResponse.json(
      {
        ok: false,
        error: message,
        hint:
          "Verifica que HECOM_SUPABASE_SERVICE_ROLE_KEY sea del proyecto Hecom (tabla public.clientes).",
        steps,
      },
      { status: 500 },
    );
  }
}
