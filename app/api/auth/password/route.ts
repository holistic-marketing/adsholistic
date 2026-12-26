import { createClient } from "@/lib/supabase/server";
import { userIsAllowedAdmin } from "@/lib/admin/allowlist";
import { authClientIp, checkAuthRateLimit } from "@/lib/auth/auth-rate-limit.server";
import { cleanEmail } from "@/lib/security/events";
import { boundedJson, sameOrigin } from "@/lib/security/body";
import { securityIdentity, securityKind, securityOutcome, withSecurityAudit } from "@/lib/security/audit.server";

export const dynamic = "force-dynamic";
export const POST = withSecurityAudit("auth.password", async (request: Request) => {
  if (!sameOrigin(request)) return Response.json({ error: "Origen no permitido." }, { status: 403 });
  let body: Record<string, unknown>;
  try { body = await boundedJson(request); }
  catch { return Response.json({ error: "Solicitud inválida." }, { status: 400 }); }
  const email = cleanEmail(body.email);
  securityKind(body.audience === "admin" ? "auth.admin.password" : "auth.client.password");
  securityIdentity(email);
  if (!email || typeof body.password !== "string" || !body.password || body.password.length > 1024) {
    return Response.json({ error: "Ingresa tu correo y contraseña." }, { status: 400 });
  }
  const limited = await checkAuthRateLimit([
    { key: `password-ip:${authClientIp(request)}`, max: 30, windowSeconds: 900 },
    { key: `password-email:${email}`, max: 10, windowSeconds: 900 },
  ]);
  if (limited) return limited;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password: body.password });
  if (error || !data.user) return Response.json({ error: "Correo o contraseña incorrectos." }, { status: 401 });
  securityIdentity(data.user.email, data.user.id);
  if (body.audience === "admin" && !userIsAllowedAdmin(data.user)) {
    await supabase.auth.signOut();
    return Response.json({ error: "Tu usuario no está habilitado para el panel admin." }, { status: 403 });
  }
  securityOutcome("success");
  return Response.json({ user: { id: data.user.id, email_confirmed_at: data.user.email_confirmed_at } },
    { headers: { "Cache-Control": "no-store" } });
});
