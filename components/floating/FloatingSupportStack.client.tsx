"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import { routes } from "@/config/routes";
import type { DashboardPersona } from "@/types/dashboard-persona";
import { StaffCalendarFab } from "./StaffCalendarFab.client";
import { SupportBot } from "@/components/support-bot/SupportBot.client";

const OnboardingWidgetLoader = dynamic(
  () =>
    import("./OnboardingWidgetLoader.client").then(
      (m) => m.OnboardingWidgetLoader,
    ),
  { ssr: false },
);

export function FloatingSupportStack({
  persona = "cliente",
  userName = null,
}: {
  persona?: DashboardPersona;
  userName?: string | null;
}) {
  const pathname = usePathname();
  const onSupportPage =
    pathname === routes.support || pathname.startsWith(`${routes.support}/`);
  const needsStickyLift =
    pathname === routes.payments ||
    pathname.startsWith(`${routes.payments}/`) ||
    pathname === routes.adAccounts ||
    pathname.startsWith(`${routes.adAccounts}/`);
  const isStaff = persona === "gerente" || persona === "super_admin";

  // Soporte (burbuja de chat y avisos de chat) se quitó del panel (2026-11-19).
  // Staff: solo la agenda personal a la derecha.
  if (isStaff) {
    return <StaffCalendarFab />;
  }

  // En /support la página completa es el canal; sin WhatsApp ni burbuja duplicada.
  if (onSupportPage) {
    return null;
  }

  return (
    <div
      className={cn(
        "pointer-events-none fixed right-3 z-30 flex max-w-[calc(100vw-1.5rem)] flex-col items-end gap-2 sm:right-5 sm:gap-3 md:bottom-6 md:right-6",
        needsStickyLift
          ? "bottom-[4.75rem] sm:bottom-[5.25rem] md:bottom-6"
          : "bottom-3 sm:bottom-5",
      )}
    >
      <div className="pointer-events-auto flex w-full max-w-[calc(100vw-1.5rem)] flex-col items-end gap-2 sm:max-w-none sm:gap-3">
        <OnboardingWidgetLoader chatOpen={false} />
        <SupportBot userName={userName} />
      </div>
    </div>
  );
}
