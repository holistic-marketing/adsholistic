import Script from "next/script";

/**
 * Web chat de Whaticket (conexión «Holistic Marketing web», departamento Prospección Inicial).
 * Solo se monta en la landing pública. Pide nombre, correo y teléfono antes de abrir el chat.
 * El token del widget es público por diseño (va en el HTML de cualquier página que lo use).
 */
const widgetConfig = {
  token:
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjb21wYW55SWQiOiIzZTZlOWRmZC00NDljLTQ2ODctYjZmNy1iODk5MzM3MGRkZmQiLCJjb25uZWN0aW9uSWQiOiI3ODdiMzM1YS0wMjEzLTRkNzItODdmMC0xYWU4MWQ1ZmRmYzAiLCJpYXQiOjE3OTYzMDcwMzJ9.rlRuUvEBlYFhFTwXs3XswZtwrdWfP5lN2gwrYMQBBDk",
  title: "Holistic Marketing",
  iconUrl: "https://www.adsholistic.com/brand/chat-icon-h.png?v=2",
  position: "right",
  toggleButtonEnabled: true,
  chatColor: "#f97316",
  isAudioEnabled: false,
  requestName: true,
  requestEmail: true,
  requestNumber: true,
};

/** El tamaño del widget es fijo en Whaticket (380×565); se agranda con CSS desde la esquina inferior derecha. */
const widgetScaleCss =
  "#wtt-widget-iframe{transform-origin:bottom right!important}" +
  "@media (min-width:768px){#wtt-widget-iframe{transform:scale(1.4)!important}}" +
  "@media (min-width:768px) and (min-height:880px){#wtt-widget-iframe{transform:scale(1.6)!important}}";

export function WhaticketChat() {
  return (
    <>
      <style>{widgetScaleCss}</style>
      <Script
        id="whaticket-widget-config"
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{
          __html: `window.WTT_API = { config: ${JSON.stringify(widgetConfig)} };`,
        }}
      />
      <Script
        id="whaticket-widget"
        strategy="afterInteractive"
        src="https://public.whaticket.com/widget/production/wtt-widget-default.js"
      />
    </>
  );
}
