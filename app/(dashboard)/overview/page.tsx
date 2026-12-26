import { timedPage } from "@/lib/perf/perf-log.server";
import { Suspense } from "react";
import { dashboardClasses } from "@/lib/ui/dashboard-classes";
import {
  ClienteScopedOverview,
  OverviewAccountSpend,
  OverviewAccountSpendFallback,
} from "@/features/clientes/components/ClienteScopedOverview";
import { PickClienteEmpty } from "@/features/clientes/components/PickClienteEmpty";
import { OverviewWallet, OverviewWalletCard } from "@/features/clientes/components/OverviewWallet";
import { overviewFirstPaintDashboard } from "@/features/clientes/lib/overview-dashboard-query";
import { isHecomAccountHiddenForCliente } from "@/lib/hecom/bm-bucket.shared";
import { getHecomClienteDashboard } from "@/lib/hecom/cliente-dashboard.server";
import {
  getActingAsCliente,
  getSelectedHecomCliente,
} from "@/lib/hecom/selected-cliente.server";
import { isOtpTestClienteId } from "@/lib/hecom/clientes.server";
import { requireSession } from "@/lib/auth/guards.server";
import {
  resolvePaymentsFundingCapabilities,
  withActAsClienteView,
} from "@/lib/payments/funding-roles.server";

export const dynamic = "force-dynamic";

async function OverviewPage() {
  const session = await requireSession();
  const rawFunding = await resolvePaymentsFundingCapabilities({
    email: session.email,
    role: session.role,
  });
  const actingAsCliente = await getActingAsCliente(session.id);
  const funding = withActAsClienteView(rawFunding, actingAsCliente);
  const canChangeCliente =
    funding.isStaff || funding.isSuperAdmin || actingAsCliente;

  let selected = await getSelectedHecomCliente(session.id);
  if (
    selected &&
    rawFunding.isStaff &&
    isOtpTestClienteId(selected.id) &&
    !rawFunding.isSuperAdmin
  ) {
    selected = null;
  }

  if (!selected) {
    return (
      <div className={dashboardClasses.page}>
        <PickClienteEmpty
          section="la descripción general"
          mode={canChangeCliente ? "staff" : "cliente"}
        />
      </div>
    );
  }

  let data: Awaited<ReturnType<typeof getHecomClienteDashboard>> = null;
  try {
    data = await getHecomClienteDashboard(selected.id, overviewFirstPaintDashboard);
  } catch (error) {
    console.error("[overview] dashboard failed", {
      clienteId: selected.id,
      error: error instanceof Error ? error.message : "unknown",
    });
  }

  if (!data) {
    return (
      <div className={dashboardClasses.page}>
        <PickClienteEmpty
          section="la descripción general"
          mode={canChangeCliente ? "staff" : "cliente"}
        />
      </div>
    );
  }

  // Solo la lista: los totales de gasto y pagos siguen contando todas las cuentas.
  const accounts = data.accounts.filter((a) => !isHecomAccountHiddenForCliente(selected.id, a));

  return (
    <div className={dashboardClasses.page}>
      <ClienteScopedOverview
        data={{ ...data, accounts }}
        canChangeCliente={canChangeCliente}
        wallet={
          <OverviewWallet
            clienteId={selected.id}
            sessionOrganizationId={session.organizationId || null}
            feePercent={data.summary.depositFeePercent}
          />
        }
        walletCard={
          <OverviewWalletCard
            clienteId={selected.id}
            sessionOrganizationId={session.organizationId || null}
            feePercent={data.summary.depositFeePercent}
          />
        }
        accountSpend={
          <Suspense fallback={<OverviewAccountSpendFallback />}>
            <OverviewAccountSpend
              clienteId={selected.id}
              accounts={accounts}
              gastos={data.gastos}
              anchorDate={data.summary.dailyAnchorDate}
            />
          </Suspense>
        }
      />
    </div>
  );
}

export default timedPage("/overview", OverviewPage);
