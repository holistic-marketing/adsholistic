/**
 * Mínimo de TikTok para fondear una cuenta con cash del BM (`/bc/transfer/`
 * RECHARGE en BM 200/300). Por debajo responde 40002
 * TRANSFER_AMOUNT_BELOW_MIN_LIMIT. No aplica a BM 10/30 (suben presupuesto)
 * ni a sacar saldo (REFUND).
 */
export const TIKTOK_MIN_TOPUP_CENTS = 1000;

/** El monto no llega al mínimo de TikTok. Se lanza antes de mover saldo. */
export class TikTokMinTopUpError extends Error {
  constructor(amountCents: number) {
    super(
      `TikTok pide mínimo ${(TIKTOK_MIN_TOPUP_CENTS / 100).toFixed(2)} USD para recargar esta cuenta y el monto es ${(amountCents / 100).toFixed(2)} USD. No se movió saldo.`,
    );
    this.name = "TikTokMinTopUpError";
  }
}

export function assertTikTokMinTopUp(amountCents: number): void {
  if (amountCents < TIKTOK_MIN_TOPUP_CENTS) {
    throw new TikTokMinTopUpError(amountCents);
  }
}

/** Respuesta de TikTok por monto bajo el mínimo (el texto a veces trae los montos en medio). */
export function isTikTokBelowMinTransferMessage(message: string): boolean {
  return /TRANSFER_AMOUNT_BELOW_MIN_LIMIT|amountToTransfer\b.*\bis less than transferableAmount|min_transferable|minimum.*transfer/i.test(
    message,
  );
}
