# Handoff: migración de clientes BM 10 → BM 200 (TikTok)

Fecha: 2026-11-22. Estado para retomar en otro agente.

## Contexto

- El **BM 10** (`7652451146933698576`) no tiene crédito: está "en mantenimiento" para los clientes. Las cuentas nuevas se dan en el **BM 200** (`7575005779271614480`, multi-PA: requiere `payment_portfolio_id`).
- Las invitaciones por correo de TikTok a veces no llegan. Como puente, la cuenta del BM 200 se **comparte como socio al BM 10** (el cliente ya era miembro del BM 10) y se le asigna a su usuario ahí: la ve al instante.
- Objetivo final: cada cliente directo en el BM 200 y **nada del BM 200 visible en el BM 10**. El equipo (Sebastián) se confundió con "se mezcló la BM 10 y la 200"; ya se les explicó que es solo un préstamo temporal.

## Estado por cliente

| Cliente | Cuentas BM 200 (advertiser_id) | Estado |
|---|---|---|
| Robinson Velásquez | 200.0 `7700732983497457671` | ✅ Directo en BM 200 (usuario AUTOECOM14000) y compartido quitado |
| Ximena Jaño | 201.0 | ✅ Siempre directo en BM 200 |
| Jhoseph Carranza | 200.0 `7700732964849614856`, 203 `7710628166960152583`, 204 `7710628173368688647`, 205 `7710652111758835730` | Usuario BRUNO PORTALES ya tiene 200/203/204 directo en BM 200 (falta asignarle 205). Invitación pendiente a su correo principal. Sigue compartido al BM 10 |
| Marcelo Pucurimay | 200.0 `7700732980628668424` | Invitación BM 200 pendiente. Sigue compartido al BM 10 |
| Wilder Remolina | 200.0 `7700733003055529992` | Invitación BM 200 pendiente. Pautando OK (2 ad groups entregando, saldo ~$412). Sigue compartido al BM 10 |

Los correos e IDs de invitación están en la tabla `tiktok_bc_invites` (status `pending`, `created_by = 'separar BM10/BM200'`).

**Píxeles (commit 2cbeda21, 2026-11-23):** al quitar lo compartido la cuenta perdía los píxeles que veía vía BM 10 (le pasó a Robinson; arreglado a mano: píxel `DB9E1D3C77U51S8QSI8G` transferido de su cuenta 10.0 al BM 10, compartido al BM 200 y vinculado a su 200.0). Ahora el cron lleva los píxeles antes de quitar lo compartido; si no puede, deja la cuenta compartida y avisa por correo.

**Automático (commit e10a2335):** cuando el cron de invitaciones detecta que aceptaron, asigna sus cuentas en el BM 200 y llama `/bc/partner/asset/delete/` para quitar lo compartido al BM 10 (`removeTempPartnerShares` en `lib/integrations/tiktok/bc-invites.server.ts`). Corre cada ~15 min.

## Pendientes

1. **Verificar** que Joseph, Marcelo y Wilder acepten y que el cron quite lo compartido: `node --use-system-ca scripts/ops/tiktok-bc.mjs sharing` (debería quedar vacío al final).
2. **Joseph 205** (`7710652111758835730`): asignarla a BRUNO PORTALES (`7682110218344481810`) en BM 200: `... tiktok-bc.mjs assign200 7710652111758835730 7682110218344481810`.
3. **Joseph – TikTok "NovaShop"** (`7682150446068449300`): ya vinculado al BM 200, falta asignarlo a la cuenta publicitaria que él elija (en UI: Cuentas → cuenta → Añadir recursos → Cuentas de TikTok).
4. **Renombrar manual en TikTok UI** (la API dice OK pero no aplica):
   - `7710628166960152583` → "Joseph Carranza 203.0 USD - Agencia"
   - `7710628173368688647` → "Joseph Carranza 204.0 USD - Agencia"
   - `7710652111758835730` → "Joseph Carranza 205.0 USD - Agencia"
5. **Cancelar en UI** la invitación vieja del BM 200 que incluía la cuenta liberada 201 (`7710651979453923336`).
6. Si un cliente no acepta tras 8 reinvitaciones (status `failed`), decidir con el usuario.

## Lo que se arregló hoy (commits en main)

- `0e65cb67` – reconocer miembro aceptado aunque TikTok enmascare el correo (`p***4@gmail.com`).
- `fe283f1e` – si `TIKTOK_BC_FUNDING_ENABLED` está apagado, asignar/transferir/recuperar **falla** en vez de mover solo el panel. Origen: una transferencia corrida desde un script local (sin el flag) movió solo el ledger de Joseph 203→205; se corrigió a mano (REFUND 54.28 en 203, RECHARGE 54.28 en 205). Auditoría de 30 días: solo 3 movimientos `ledger_only` (Robinson forzado a propósito, Frank Cari antiguo sin descuadre actual, Joseph corregido). Producción tiene el flag activo.
- `e10a2335` – quitar automáticamente lo compartido al BM 10 cuando aceptan la invitación del BM 200.

## Cómo operar

- Script de apoyo: `scripts/ops/tiktok-bc.mjs` (lee `TIKTOK_ACCESS_TOKEN` de `.env.local`, correr desde la raíz). Modos útiles:
  - `sharing` – cuentas BM 200 compartidas al BM 10 y sus usuarios
  - `assetmembers <bc_id> <advertiser_id>` – quién tiene la cuenta
  - `members <palabra>` – buscar miembros del BM 200
  - `assign200 <adv> <user_id>` / `assign10 <adv> <user_id>` – asignar cuenta
  - `shareadv <adv>` / `unshare <adv>` – compartir/quitar socio BM 200 → BM 10
  - `advbal <adv>` – saldo TikTok de la cuenta en BM 200
  - `adgroups <adv>` – ad groups y si entregan
  - `ttaccounts` – cuentas de TikTok vinculadas al BM 200
  - `pixel-link200 <pixel> <adv>` – vincular píxel compartido a una cuenta
- Scripts TS contra la lib del repo:
  ```
  JITI_ALIAS='{"@/":"<repo>/","server-only":"<ruta>/empty.cjs"}' node --use-system-ca --import jiti/register --env-file=.env.local script.ts
  ```
  (`empty.cjs` = archivo vacío; si falta `libphonenumber-js`, `npm install --no-save libphonenumber-js@1.13.17`).
- Datos: Supabase principal `jxiifmlbmqmokgmillup` (`ad_accounts`, `ad_account_balances`, `ledger_journals`, `tiktok_bc_invites`). Hecom tiene Supabase aparte (`createHecomAdminClient`): `cliente_tiktok_cuentas`, `clientes`.

### Flujo para dar cuenta BM 200 a un cliente del BM 10

1. Dar cuenta libre (`staffGiveFreeTikTokAccounts`, bm `200`) → asigna nombre serial.
2. Invitar al BM 200 (`inviteClienteToBc`) — queda en seguimiento y el cron reinvita cada 6 h.
3. Si lo necesita ya: `shareadv <adv>` + `assign10 <adv> <user_id BM10>` (lo ve al instante). Al aceptar, el cron quita el compartido solo.
4. Píxel: en BM 10 UI → Socios → BM 200, permiso solo "Publicación de anuncios de píxel"; luego `pixel-link200`.
5. Cuenta de TikTok (perfil): BM 200 → Cuentas de TikTok → Vincular existente → QR (nivel "Publicar anuncios", solo "Publicaciones existentes"). El QR se escanea **desde la app TikTok** (Perfil → Añadir amigos → escáner); con la cámara da error 50002.

## Reglas del usuario

- Mensajes para clientes/equipo: español, informales, directos, sin saludos ni emojis.
- Guiar UI paso a paso, esperando captura.
- Permisos mínimos (Estándar, sin finanzas, solo sus cuentas).
- Cambios en datos de producción: confirmar con el usuario antes.
- Nunca imprimir tokens ni secretos.
