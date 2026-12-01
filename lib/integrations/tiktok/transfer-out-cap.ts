/**
 * TikTok no deja sacar todo el saldo (REFUND) de una cuenta que está
 * publicando: responde 40002 con "The maximum amount you can transfer out is
 * 15.07000 USD. If you want to transfer out all of your balance, you need to
 * pause advertising for 3 hours." Ese máximo sí se puede sacar ya.
 */
export class TikTokTransferOutCappedError extends Error {
  readonly maxTransferableCents: number;

  constructor(maxTransferableCents: number) {
    const usd = (maxTransferableCents / 100).toFixed(2);
    super(
      maxTransferableCents > 0
        ? `La cuenta de origen está publicando anuncios y TikTok solo deja sacar ${usd} USD ahora. Para sacar todo el saldo, pausa sus anuncios 3 horas.`
        : "La cuenta de origen está publicando anuncios y TikTok no deja sacar saldo ahora. Pausa sus anuncios 3 horas y vuelve a intentarlo.",
    );
    this.name = "TikTokTransferOutCappedError";
    this.maxTransferableCents = maxTransferableCents;
  }
}

/** Centavos que TikTok deja sacar según su mensaje, o null si el error es otro. */
export function parseTikTokMaxTransferOutCents(message: string): number | null {
  const match = /maximum amount you can transfer out is\s*([\d,]*\.?\d+)/i.exec(message);
  if (!match) return null;
  const usd = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(usd) || usd < 0) return null;
  // Hacia abajo: pedir un centavo de más vuelve a fallar.
  return Math.floor(usd * 100 + 1e-6);
}
