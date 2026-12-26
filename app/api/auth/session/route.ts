import { withSecurityAudit, securityIdentity } from "@/lib/security/audit.server";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session.server";

async function handleGET() {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ authenticated: false }, { status: 401 });
  }

  securityIdentity(session.email, session.id);
  return NextResponse.json({
    authenticated: true,
    emailConfirmed: session.emailConfirmed,
    profileStatus: session.profileStatus,
    user: {
      id: session.id,
      name: session.name,
      email: session.email,
      role: session.role,
      organizationId: session.organizationId,
      organizationName: session.organizationName,
    },
  });
}

export const GET = withSecurityAudit("auth.session", handleGET);
