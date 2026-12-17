# Analizar el asistente de soporte con IA

Todo intercambio queda en `public.support_bot_turns` (Supabase **principal**, proyecto `jxiifmlbmqmokgmillup`).
Una fila = un mensaje del cliente + la respuesta del bot. Solo se lee con la llave de servicio.

Resultado (`outcome`): `answered` (respondió), `asked_advisor` (pidió asesor y se le preguntó qué necesita),
`advisor_given` (se le dio el contacto), `escalated` (el bot creó un ticket de soporte), `degraded`/`error` (falló y se mandó al WhatsApp).
`helpful`: lo que contestó el cliente a "¿Te ayudó?" (true/false/null).

## Resumen del período
```sql
select count(distinct conversation_id) as conversaciones,
       count(distinct hecom_cliente_id) as clientes,
       count(*) as mensajes,
       count(*) filter (where outcome = 'answered') as respondidos,
       count(*) filter (where outcome = 'escalated') as tickets_creados,
       count(*) filter (where outcome in ('asked_advisor','advisor_given')) as pidieron_asesor,
       count(*) filter (where outcome in ('degraded','error')) as fallos,
       count(*) filter (where helpful is true) as util_si,
       count(*) filter (where helpful is false) as util_no,
       round(avg(latency_ms)) as ms_promedio
from public.support_bot_turns where created_at > now() - interval '7 days';
```

## Conversaciones que el bot resolvió solo
Resuelta = ninguna fila con ticket, asesor, fallo o "No me ayudó".
```sql
select conversation_id, max(cliente_name) as cliente, count(*) as mensajes, min(created_at) as inicio
from public.support_bot_turns
group by conversation_id
having bool_and(outcome = 'answered') and not bool_or(helpful is false) and not bool_or(offer_human)
order by inicio desc limit 50;
```

## Lo que NO resolvió (revisar primero)
```sql
select created_at, cliente_name, outcome, helpful, left(user_text, 160) as pregunta, left(bot_reply, 200) as respuesta
from public.support_bot_turns
where outcome in ('escalated','degraded','error','advisor_given') or helpful is false
order by created_at desc limit 50;
```

## Qué preguntan más (herramientas que usó el bot)
```sql
select unnest(tools) as herramienta, count(*) from public.support_bot_turns group by 1 order by 2 desc;
```

## Leer una conversación completa
```sql
select turn_index, created_at, user_text, bot_reply, outcome, helpful
from public.support_bot_turns where conversation_id = '<ID>' order by turn_index, created_at;
```

Notas: los textos son de clientes, solo para uso interno del equipo. El bot no guarda contraseñas a propósito,
pero un cliente podría escribirlas: si aparece alguna, bórrala de la tabla. El bot nunca recibió datos de otros clientes.
