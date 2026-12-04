/**
 * Reembolsos apagados por gerencia (diciembre 2026): nadie puede pedirlos ni aprobarlos
 * hasta cerrar la revisión de seguridad. Rechazar solicitudes viejas sigue permitido.
 * Para reactivarlos, cambiar a false.
 */
export const REFUNDS_DISABLED = true;

export const REFUNDS_DISABLED_MESSAGE =
  "Los reembolsos están desactivados por ahora. Escribe a soporte si necesitas ayuda con tu saldo.";
