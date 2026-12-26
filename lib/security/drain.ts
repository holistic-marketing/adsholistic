import { createHmac, timingSafeEqual } from "node:crypto";

/** Verify Vercel's documented signature over the exact received bytes. */
export function validDrainSignature(bytes: Uint8Array, signature: string | null, secret: string | undefined): boolean {
  if (!secret || !signature || !/^[a-f0-9]{40}$/i.test(signature)) return false;
  const expected = createHmac("sha1", secret).update(bytes).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}
