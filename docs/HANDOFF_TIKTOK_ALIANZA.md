# Handoff: alianza con TikTok / ByteDance

Fecha: 2026-11-24. Tema aparte de BlueFocus/Meta (ver `docs/bluefocus/`) y de la migración BM10→BM200 (`docs/HANDOFF_BM10_BM200.md`).

## Contexto

- Holistic Marketing (Perú) maneja cuentas TikTok Ads para clientes de LATAM a través de AdsHolistic.
- Gerencia pidió buscar una alianza con TikTok/ByteDance. El usuario es el programador, no el comercial: hay que darle todo listo (textos, pasos).
- El equipo está **en China** estas semanas, así que puede haber reuniones presenciales.
- Facturación declarada: ~2M USD al mes (no verificado). **Gasto real en TikTok Ads registrado en AdsHolistic** (ledger, `ad_spend_recorded`):

| Mes 2026 | Gasto TikTok | Clientes |
|---|---|---|
| Septiembre | ~22 mil USD | 18 |
| Octubre | ~91 mil USD | 40 |
| Noviembre (al 24) | ~78 mil USD | 32 |

  Puede haber más gasto fuera de AdsHolistic: preguntarle al usuario.
- **Todavía no son partners oficiales** de TikTok. El usuario dice que tiene un contacto en TikTok, pero todavía no dio nombre ni correo.

## Qué se averiguó

- **ByteDance/TikTok no publica correos de alianzas.** Los dominios `@tiktok.com`, `@bytedance.com`, `@c.tiktok.com` y `@advertiser.tiktok.com` sirven solo para verificar que un representante es real ([guía oficial](https://ads.tiktok.com/resources/help/article/identifying-genuine-outreach-if-contacted-by-tiktok-for-business?lang=es)). No inventar direcciones.
- Canales oficiales:
  - Formulario TikTok for Business LATAM: https://www.tiktok.com/business/es-LA/contact (marcar "soy agencia").
  - Postular como Marketing Partner: https://partners.tiktok.com. Según blogs (sin confirmar), piden ~50 mil USD de gasto en 90 días; ya se cumple.
  - Agency Advantage / OnRamp: https://ads.tiktok.com/business/en-US/agency-on-ramp.
  - En China, TikTok vende a través de **agencias oficiales (一级代理)**, programa "TikTok for Business 出海": https://www.tiktokforbusinessoutbound.com.
- Correos citados por terceros, antiguos y sin verificar: `info_latam@tiktok.com`, `advertise@tiktok.com`, `business-services@tiktok.com`.
- **BlueFocus (蓝色光标) es una de las agencias oficiales grandes de TikTok en China.** Ya hay relación con ellos (contacto: Lodri Sinaga, grupo de Lark "API [Holistic Marketing x BlueFocus]"). Es la puerta más corta para conseguir una reunión con TikTok.

## Beneficios esperados

1. **Línea de crédito y límites más altos.** Hoy los BM se quedan sin fondos (BM 10 sin crédito, BM 300 cash).
2. **Desbloqueos de API vía ejecutivo**, por ejemplo el ticket #4569831 (multi-tier BC allowlist, para pasar cash de BM200 a BM300).
3. **Ejecutivo de cuenta**: cuentas bloqueadas, apelaciones, invitaciones, píxeles.
4. Más cuentas y menos suspensiones.
5. **Rebate (返点)** sobre el gasto: estimado 2–5% (~2–4.5 mil USD/mes). Se negocia.
6. Insignia de partner y aparecer en el directorio (ayuda a vender).
7. Betas y capacitaciones.

Ojo: la insignia y el ejecutivo vienen con el programa de partners. El crédito y el rebate son de **agencia oficial**, que pide más volumen, contrato y quizá depósito.

## Plan, en orden

1. **Pedirle a Lodri una presentación o reunión presencial** con TikTok for Business China/LATAM. Mensaje propuesto:
   > Lodri, estamos en China estas semanas. Queremos reunirnos con el equipo de TikTok for Business para hablar de una alianza: hoy gastamos alrededor de 90 mil USD al mes en TikTok Ads con más de 30 clientes en LATAM, y queremos crecer. Como BlueFocus es agencia oficial de TikTok, ¿nos pueden presentar o armar una reunión presencial con su contacto de TikTok? ¿En qué ciudad estarían?
2. **Escribirle al contacto que el usuario ya tiene en TikTok.** Falta nombre y correo. Revisar el dominio: si es @tiktok/@bytedance, es empleado de TikTok; si no, es una agencia intermedia.
3. **Llenar el formulario oficial LATAM** (marcando agencia).
4. **Postular en partners.tiktok.com**: piden datos de la empresa, especialidad, Business Center vinculado y documentos de la empresa.
5. **Preparar la reunión**: cifras de gasto, número de clientes, países, la plataforma AdsHolistic (API propia sobre la TikTok Business API) y qué pedir (crédito, rebate, ejecutivo, allowlist multi-tier).

## Datos que faltan del usuario

- Ciudad: **Yiwu** (confirmado 2026-11-24). Faltan fechas.
- Gasto: usar solo lo registrado en AdsHolistic (confirmado por el usuario).
- Nombre y correo del contacto en TikTok.
- Nombre legal de la empresa, RUC, quién firma (nombre y cargo).
- Desde qué correo de Hostinger se envía. **No hay acceso a Hostinger**: dejar el texto listo para que el usuario lo envíe, o guiarlo paso a paso por la UI.
- Gasto total en TikTok, incluyendo lo que no pasa por AdsHolistic.

## Reglas del usuario

- Respuestas en español, cortas y directas. Mensajes para terceros sin saludos largos ni emojis.
- Guiar las interfaces **un paso a la vez**: pedir captura, leer la información y recién ahí dar el siguiente paso.
- Nada sale hacia afuera (correos, formularios) sin aprobación del usuario.
- No inventar correos ni datos: si algo no está verificado, decirlo.
- Para revisar el gasto: Supabase `jxiifmlbmqmokgmillup`, `ledger_journals` (journal_type `ad_spend_recorded`) + `ledger_entries`, uniendo `ad_accounts` por `metadata->>'ad_account_id'`.
