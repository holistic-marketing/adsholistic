/** Aviso cuando TikTok no deja sacar (REFUND) el saldo de una cuenta suspendida. */
export const SUSPENDED_REFUND_MESSAGE =
  "TikTok no deja sacar el saldo mientras esta cuenta esté suspendida. El dinero no se perdió: sigue en la cuenta. Apela la suspensión y, cuando TikTok la reactive, recupéralo desde aquí.";

/**
 * El error de TikTok («abnormal state») llega ya traducido a SUSPENDED_REFUND_MESSAGE:
 * hay que reconocer los dos.
 */
export function isSuspendedRefundError(message: string): boolean {
  return /abnormal state/i.test(message) || message.includes(SUSPENDED_REFUND_MESSAGE);
}
