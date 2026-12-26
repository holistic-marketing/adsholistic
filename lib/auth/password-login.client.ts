export async function passwordLogin(email: string, password: string, audience: "admin" | "client") {
  try {
    const response = await fetch("/api/auth/password", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, audience }),
    });
    const payload = await response.json() as { error?: string; user?: { id: string; email_confirmed_at?: string } };
    return { data: { user: payload.user }, error: response.ok ? null : { message: payload.error || "No pudimos iniciar sesión." } };
  } catch {
    return { data: { user: undefined }, error: { message: "No pudimos conectar. Inténtalo nuevamente." } };
  }
}
