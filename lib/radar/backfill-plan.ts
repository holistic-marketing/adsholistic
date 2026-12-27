/**
 * Qué días faltan en radar_ad_daily y a quién pertenece cada uno
 * (sin dependencias, para tests).
 */

function shiftYmd(ymd: string, delta: number): string {
  const d = new Date(`${ymd}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export type BackfillWindow = {
  startDate: string;
  endDate: string;
  /** Corridas de ad-daily que, juntas, cubren exactamente startDate…endDate. */
  runDates: string[];
};

/**
 * El hueco más reciente entre `from` y `to`, de hasta `maxRuns` corridas. El inicio
 * se alinea a corridas completas: marcar una corrida afirma que TODOS sus días están.
 */
export function nextBackfillWindow(input: {
  from: string;
  to: string;
  covered: ReadonlySet<string>;
  resyncDays: number;
  maxRuns: number;
}): BackfillWindow | null {
  let endDate = input.to;
  while (endDate >= input.from && input.covered.has(endDate)) endDate = shiftYmd(endDate, -1);
  if (endDate < input.from) return null;

  const runDates: string[] = [];
  let day = endDate;
  while (runDates.length < input.maxRuns && day >= input.from && !input.covered.has(day)) {
    runDates.push(day);
    day = shiftYmd(day, -input.resyncDays);
  }
  return { startDate: shiftYmd(day, 1), endDate, runDates };
}

export type OwnerSnapshot = { advertiserId: string; statDate: string; hecomClienteId: string };

/**
 * Dueño de una cuenta en una fecha. Una cuenta puede pasar de un cliente a otro: el
 * gasto viejo es del anterior. Manda el primer registro de Hecom desde esa fecha y,
 * si no hay ninguno, el dueño actual.
 */
export function buildOwnerAt(
  snapshots: readonly OwnerSnapshot[],
  current: ReadonlyMap<string, string>,
): (advertiserId: string, statDate: string) => string | null {
  const byAdvertiser = new Map<string, OwnerSnapshot[]>();
  for (const s of snapshots) {
    const list = byAdvertiser.get(s.advertiserId);
    if (list) list.push(s);
    else byAdvertiser.set(s.advertiserId, [s]);
  }
  for (const list of byAdvertiser.values()) list.sort((a, b) => a.statDate.localeCompare(b.statDate));
  return (advertiserId, statDate) =>
    byAdvertiser.get(advertiserId)?.find((s) => s.statDate >= statDate)?.hecomClienteId ??
    current.get(advertiserId) ??
    null;
}
