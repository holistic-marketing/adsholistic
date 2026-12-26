import { useCallback, useEffect, useState } from "react";
import { apiClient, ApiClientError } from "@/lib/api/api-client.client";
import { loadWithRetry } from "@/lib/payments/load-with-retry";

const ATTEMPT_TIMEOUT_MS = 12_000;

/** Lo que ve el cliente: solo se culpa al tipo de cambio cuando de verdad falló (503). */
export function paymentConfigErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 401) return "Tu sesión venció. Vuelve a ingresar para recargar.";
    if (error.status === 404) return "Este link de pago ya no es válido.";
    if (error.status === 503) {
      return "El tipo de cambio SBS no está disponible en este momento. Toca Reintentar en unos segundos.";
    }
    return "No pudimos cargar los datos de pago. Toca Reintentar.";
  }
  return "Se cortó la conexión al cargar los datos de pago. Revisa tu internet y toca Reintentar.";
}

/**
 * Configuración de pago (tipo de cambio y cuentas) con reintentos automáticos.
 * Un corte breve de internet no debe dejar bloqueada la recarga.
 */
export function usePaymentConfig<T>(path: string, enabled: boolean) {
  const [state, setState] = useState<{ config: T | null; error: string | null }>({
    config: null,
    error: null,
  });
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void loadWithRetry(
      () => apiClient<T>(path, { signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS) }),
      {
        // 4xx no se arregla repitiendo; red caída y 5xx sí.
        shouldRetry: (error) =>
          !cancelled && !(error instanceof ApiClientError && error.status < 500),
      },
    )
      .then((config) => {
        if (!cancelled) setState({ config, error: null });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ config: null, error: paymentConfigErrorMessage(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [path, enabled, run]);

  const retry = useCallback(() => {
    setState((current) => ({ ...current, error: null }));
    setRun((n) => n + 1);
  }, []);

  return { config: state.config, configError: state.error, retryConfig: retry };
}
