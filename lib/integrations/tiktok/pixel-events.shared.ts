/** Eventos compartidos client/server (sin I/O TikTok). */

/**
 * Eventos que se pueden crear con una regla de dirección web en una tienda Shopify.
 * Antes los 14 estándar usaban la regla «la página contiene "/"»: cualquier visita
 * contaba como compra. Los que dependen de un clic o un formulario no tienen una
 * página propia; los manda el código del píxel y TikTok los muestra solo.
 * Tipos verificados contra pixel/list de píxeles reales (19/10/2026); la regla de
 * compra "orders" es la que ya usan los píxeles creados a mano en TikTok.
 */
export const COD_PIXEL_EVENT_DEFS = [
  { name: "ViewContent", eventType: "ON_WEB_DETAIL", statisticType: "EVERY_TIME", urlContains: "/products/" },
  { name: "Search", eventType: "ON_WEB_SEARCH", statisticType: "EVERY_TIME", urlContains: "/search" },
  { name: "InitiateCheckout", eventType: "INITIATE_ORDER", statisticType: "EVERY_TIME", urlContains: "/checkouts/" },
  { name: "CompletePayment", eventType: "SHOPPING", statisticType: "EVERY_TIME", urlContains: "orders" },
] as const;

/** El píxel lo maneja la app de TikTok en Shopify, que ya manda visitas y compras. */
export function isShopifyPartner(partnerName: unknown): boolean {
  return String(partnerName ?? "").trim().toUpperCase() === "SHOPIFY";
}

export const TIKTOK_BROWSER_TEST_EVENTS = [
  "ViewContent",
  "ClickButton",
  "Search",
  "AddToWishlist",
  "AddToCart",
  "InitiateCheckout",
  "AddPaymentInfo",
  "PlaceAnOrder",
  "CompletePayment",
  "Subscribe",
  "Contact",
  "SubmitForm",
  "Download",
  "CompleteRegistration",
] as const;
