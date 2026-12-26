const RETRY_DELAYS_MS = [600, 1_800];

/** Ejecuta `load` y, si falla, lo repite tras cada espera. Lanza el último error. */
export async function loadWithRetry<T>(
  load: () => Promise<T>,
  options: {
    shouldRetry?: (error: unknown) => boolean;
    delaysMs?: readonly number[];
  } = {},
): Promise<T> {
  const delays = options.delaysMs ?? RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await load();
    } catch (error) {
      if (attempt >= delays.length || options.shouldRetry?.(error) === false) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}
