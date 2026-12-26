"use client";

import { Button } from "@/components/ui/Button";
import { PaymentFieldError } from "./PaymentDialog";

/** Falla al cargar tipo de cambio/cuentas, con botón para reintentar sin cerrar la ventana. */
export function PaymentConfigError({
  message,
  onRetry,
}: {
  message: string | null;
  onRetry: () => void;
}) {
  if (!message) return null;
  return (
    <div className="mt-1.5 space-y-2">
      <PaymentFieldError>{message}</PaymentFieldError>
      <Button type="button" variant="outline" onClick={onRetry}>
        Reintentar
      </Button>
    </div>
  );
}
