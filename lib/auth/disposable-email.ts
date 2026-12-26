/**
 * Correos desechables: se crean en segundos y se usan para fabricar cuentas en masa
 * (ataque del 26/12/2026: 87 registros falsos). Se bloquea el dominio y sus subdominios.
 */
const DISPOSABLE_DOMAINS = new Set([
  "outlook-com.icu", "mailto.plus", "fexpost.com", "fexbox.org", "fexbox.ru", "rover.info",
  "mailbox.in.ua", "any.pink", "merepost.com", "chitthi.in", "gmeenramy.com", "tempmail.plus",
  "guerrillamail.com", "guerrillamail.net", "guerrillamail.org", "guerrillamail.biz", "guerrillamail.de",
  "guerrillamail.info", "guerrillamailblock.com", "grr.la", "sharklasers.com", "pokemail.net", "spam4.me",
  "mailinator.com", "mailinator.net", "binkmail.com", "yopmail.com", "yopmail.net", "yopmail.fr",
  "temp-mail.org", "temp-mail.io", "tempmail.com", "tempmail.net", "tempmail.dev", "tempmailo.com",
  "tempail.com", "tempr.email", "10minutemail.com", "10minutemail.net", "20minutemail.com",
  "minutemailbox.com", "throwawaymail.com", "trashmail.com", "trashmail.net", "trashmail.de",
  "getnada.com", "nada.email", "maildrop.cc", "mailnesia.com", "mailcatch.com", "mintemail.com",
  "mohmal.com", "moakt.com", "moakt.cc", "emailondeck.com", "fakeinbox.com", "fakemail.net",
  "dispostable.com", "discard.email", "discardmail.com", "getairmail.com", "inboxkitten.com",
  "mail.tm", "mail.gw", "1secmail.com", "1secmail.net", "1secmail.org", "burnermail.io",
  "dropmail.me", "emltmp.com", "spamgourmet.com", "tmpmail.org", "tmpmail.net", "tmail.ws",
  "linshiyouxiang.net", "luxusmail.org", "harakirimail.com", "spambox.us",
]);

/** Terminaciones reservadas: nunca reciben correo real. */
const RESERVED_SUFFIXES = ["example", "invalid", "test", "localhost", "example.com", "example.org", "example.net"];

export function isDisposableEmail(emailRaw: string): boolean {
  const email = String(emailRaw ?? "").trim().toLowerCase();
  const domain = email.slice(email.lastIndexOf("@") + 1).replace(/\.+$/, "");
  const labels = domain.split(".");
  if (labels.length < 2 || labels.some((label) => !label)) return true;
  for (let i = 0; i < labels.length; i += 1) {
    const suffix = labels.slice(i).join(".");
    if (DISPOSABLE_DOMAINS.has(suffix) || RESERVED_SUFFIXES.includes(suffix)) return true;
  }
  return false;
}
