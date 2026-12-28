import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

/** Deja en audit_logs qué super admin abrió el Real Profit de qué cliente. */
export async function recordRealProfitView(
  userId: string,
  cliente: { id: string; name: string },
): Promise<boolean> {
  const { error } = await createAdminClient().from("audit_logs").insert({
    actor_user_id: userId,
    action: "realprofit.view_client",
    entity_type: "hecom_cliente",
    metadata: { hecom_cliente_id: cliente.id, name: cliente.name },
  });
  if (error) console.error("[realprofit-view] audit_failed", { message: error.message });
  return !error;
}
