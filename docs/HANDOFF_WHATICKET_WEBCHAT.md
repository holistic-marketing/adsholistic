# Web chat de Whaticket en la landing de AdsHolistic

Para el Claude que trabaja el CRM (`C:\hcwt\hc`). La landing que buscas **no está en ese repo**: está en este (`C:\Users\Public\Documents\adsholistic`, Next.js).

## Dónde está lo que buscas

- Página: `app/page.tsx` (ruta `/`). Renderiza `features/landing/LandingPage.tsx`.
- Es la portada con "Registrarme / Iniciar sesión" (idiomas es/en/pt/zh con `?lang=`).
- Layout raíz: `app/layout.tsx`. Ahí ya hay `<script>` en el head y el `<body>`.

## Pasos

1. En Whaticket (a mano, la API no crea conexiones): Conexiones → Agregar → Whati Chat.
   - Nombre: `Holistic Marketing web`.
   - Departamento: `Prospección Inicial`.
   - Pestaña Integración: copiar el `<script>…</script>`. No es secreto.
2. Pasar el script a quien edita este repo. No uses la conexión `Flipy chatweb` (`wtk.chat/holistic-marketing`): mezclaría los chats de Flipy con los de Holistic.
3. En este repo, cargar el script **solo en la landing** (no en el dashboard), con `next/script` (`strategy="afterInteractive"`) dentro de `features/landing/LandingPage.tsx`.

## CSP: sin esto el widget no carga

`next.config.ts` define una Content-Security-Policy estricta. Hay que añadir el dominio del widget (sale en el `<script src="…">` del código de integración, p. ej. `wtk.chat`) a:

- `script-src`
- `connect-src` (incluye `wss://` si el chat usa websocket)
- `frame-src` (si el widget abre un iframe)
- `img-src` y `style-src` si carga imágenes o estilos propios

Además `X-Frame-Options: DENY` y `frame-ancestors 'none'` solo afectan a que otros embeban AdsHolistic; no bloquean al widget.

## Comprobar

- Abrir `/` en producción: el botón del chat aparece y un mensaje de prueba llega al Inbox, departamento `Prospección Inicial`.
- Consola del navegador sin errores `Refused to load … Content Security Policy`.

## No hacer

- No subir código ni push sin confirmación del usuario.
- No mezclar con la conexión de Flipy.
