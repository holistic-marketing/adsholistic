# Revisión de acceso — 26 de diciembre de 2026

## Hallazgos confirmados

- 87 fichas del CRM Hecom creadas el 26/12 UTC mediante el registro OTP antiguo.
- 84 direcciones coinciden con la política existente de dominios desechables/reservados; otras 3 requieren atribución adicional. Los nombres de pruebas no demuestran quién las creó.
- Ninguna de las 87 direcciones tiene usuario en Supabase Auth de Adsholistic o Hecom, ni vínculos en `hecom_cliente_user_links`, ni cuentas en `cliente_tiktok_cuentas` al revisar.
- Solo una coincide con un usuario de Clerk, de dominio reservado, sin `last_sign_in_at`. Se bloqueó reversiblemente en Clerk y se verificó `banned=true`.
- No se confirmó el reporte de 70 sesiones simultáneas. Las fichas de CRM no equivalen a sesiones autenticadas; estas consultas tampoco prueban ausencia de toda actividad histórica.
- El endpoint antiguo de registro ya estaba cerrado con Clerk activo en el commit d5ff4c8d.
- El precheck creaba identidades usando la API administrativa de Clerk, que verificaba las direcciones por defecto. El formulario exige código por correo para iniciar sesión; crear una identidad no crea un buzón.

## Refuerzo

- Fallos de la RPC, resultados inválidos, excepciones y timeout: respuesta 503 con `Retry-After: 60`, sin ejecutar el envío/verificación/provisión posterior.
- Límites superados: 429. Solo un cero explícito en todos los contadores autoriza continuar.
- El precheck de Clerk usa la misma RPC atómica que OTP, eliminando su lectura/escritura separada.
- Las identidades nuevas del precheck se crean con `emailAddressIdentificationStatus: ["reserved"]`; requieren verificar el correo.
- Política de dominios aplicada también al precheck, al puente Clerk y al envío/verificación OTP para cubrir fichas antiguas.
- Next.js y eslint-config-next actualizados de 16.2.10 a 16.5.3; cross-spawn actualizado dentro de su rango compatible. Auditoría npm posterior: cero alertas críticas; persisten 12 altas y 11 moderadas en otras dependencias. Esto no constituye una auditoría completa de la plataforma.
- Firewall: regla por IP, 60 POST por minuto, limitada a request/verify/register/lookup-email OTP y precheck Clerk. No incluye consultas de sesión, callbacks, pagos ni webhooks. Los contadores del firewall son regionales; la aplicación mantiene límites más estrictos en base de datos.

## Operación

La disponibilidad del login depende ahora de la base de datos del limitador. Ante 503 revisar `auth_rate_limit_failed`, la RPC y sus permisos; no restaurar el comportamiento que permite acceso ante errores.

Los registros de CRM se conservaron como evidencia. No se borraron clientes ni movimientos financieros. El buzón de Hostinger requiere reconexión; no se inspeccionó su contenido.

## Validación

Pruebas unitarias: fallos de base, valores nulos/malformados, límites combinados y respuestas 503/429. Validación TypeScript y ESLint (advertencias previas ajenas al cambio).

La RPC se comprobó en una transacción revertida: 70 consumos, 20 permitidos y 50 limitados. Esto valida el umbral; no es una prueba de carga concurrente.

La protección de previews impedía observar el firewall mediante solicitudes anónimas. Se verificó con una regla temporal limitada por cabecera de prueba en producción, usando JSON inválido para evitar crear usuarios o enviar correos: 51 respuestas 400 y 14 respuestas 429. Después se activó la regla definitiva `rule_auth_post_burst_protection_1AlvKF` y se retiró la regla temporal. Los contadores pueden incluir solicitudes previas dentro de la ventana.
