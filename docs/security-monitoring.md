# Monitoreo de seguridad

La captura de Adsholistic y el receptor firmado de Vercel escriben en public.security_events de la base Hecom, usando la conexión de servidor existente. El panel central está en el CRM de Hecom (/crm/seguridad), con acceso exclusivo a los gerentes autorizados en el servidor. No se publica un panel en Adsholistic. La migración de la base central se versiona en el repositorio Hecom; la tabla inicial de Proyectovv permanece como antecedente de la transición, sin nuevas escrituras.

## Fuentes y alcance

- **Aplicación:** solicitud y verificación de OTP, precheck y callback de Clerk, registro antiguo cerrado, consultas de sesión/acceso administrativo, contraseñas enviadas por los formularios administrativos y de clientes, visitas a páginas cubiertas por el proxy. El correo introducido se registra antes de consultar los límites. Solo una autenticación confirmada se marca como ingreso exitoso.
- **Vercel / firewall:** entrega firmada de logs de producción de los proyectos incluidos en config/security-projects.json. Incluye metadatos HTTP y decisiones WAF disponibles en el proveedor. Cada fila es un registro, no necesariamente una solicitud o visitante único. Una solicitud puede generar varios registros; consultar las fuentes por separado evita sumar autenticaciones y logs HTTP como si fueran usuarios distintos.
- **Navegador:** intentos y errores de códigos enviados directamente a Clerk. Son reportes no verificados que un visitante puede omitir o falsificar; nunca acreditan autenticación. El callback de servidor sí valida la sesión.
- **Evidencia histórica:** importaciones explícitas de registros conservados. No se reconstruyen IP ni correos completos cuando la evidencia original solo contenía valores enmascarados.
- **Auditoría administrativa:** consulta del panel y exportaciones, asociadas al administrador autenticado.

Las llamadas directas a los proveedores de autenticación que no pasan por la aplicación requieren los registros propios de Clerk/Supabase; el panel no garantiza capturar todos esos intentos. Los registros de Supabase Auth consultados al implementar este panel no tenían entradas. Los rechazos WAF no incluyen el cuerpo HTTP ni, por tanto, el correo introducido; el identificador de solicitud permite correlacionar cuando exista un evento de aplicación.

## Datos y retención

Se conservan IP validada, ubicación aproximada enviada por Vercel cuando existe, ruta sin query, método, estado HTTP, agente de usuario, identificador de solicitud, correo introducido y usuario autenticado cuando está comprobado. No se almacenan contraseñas, OTP, cookies, tokens, cuerpos completos, query strings ni mensajes arbitrarios del drain. Los campos no disponibles se muestran explícitamente como tales. Una IP/ubicación no identifica por sí sola a una persona.

El cron `/api/jobs/security-retention` elimina tráfico rutinario de más de 90 días. Las fuentes `historical` y `admin` se conservan para auditoría. La exportación JSON incluye hasta 1.000 registros, los filtros aplicados y un indicador de truncamiento. La interfaz indica si no se han recibido logs del firewall.

## Operación

`SECURITY_DRAIN_SECRET` se configura solo en producción y debe coincidir con el secreto de firma del drain. El receptor valida el HMAC documentado por Vercel sobre los bytes originales, limita el tamaño, exige el proyecto y ambiente correctos y deduplica por identificador del proveedor. Devuelve 503 si la persistencia falla para permitir reintentos del proveedor. Las escrituras de aplicación registran un fallback saneado en los logs de ejecución si falla la base; no constituye garantía de entrega ante una caída completa.

El enlace del panel central abre Vercel usando los permisos de la cuenta del administrador. La aplicación no recibe las credenciales de Vercel del operador. El panel no bloquea automáticamente IP por volumen o por aparecer en una exportación de clientes.

## Verificación

`node --experimental-strip-types --test lib/security/events.test.ts lib/auth/auth-rate-limit.test.ts`

`npm run validate` y `npm run build`.

Tras desplegar: comprobar rechazo de exportación anónima del CRM, rechazo de drain sin firma, registro del correo de un intento controlado sin enviar códigos, recepción real del drain, y permisos SQL de las funciones/tabla. No simular ataques masivos en producción.
