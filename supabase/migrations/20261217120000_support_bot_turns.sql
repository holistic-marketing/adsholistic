-- Registro del asistente de soporte con IA (burbuja del panel del cliente).
-- Una fila por intercambio: lo que escribió el cliente, lo que respondió el bot y cómo terminó.
-- Solo lo lee el equipo con la llave de servicio (RLS activa y sin políticas).
create table if not exists public.support_bot_turns (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  conversation_id text not null,
  turn_index integer not null default 1,
  user_id uuid,
  organization_id uuid,
  hecom_cliente_id text,
  cliente_name text,
  user_text text not null,
  bot_reply text not null,
  tools text[] not null default '{}',
  -- answered | asked_advisor | advisor_given | escalated | degraded | error
  outcome text not null default 'answered',
  offer_human boolean not null default false,
  contact text,
  ticket_created boolean not null default false,
  latency_ms integer,
  -- Respuesta del cliente a "¿Te ayudó?": true = sí, false = no, null = no contestó.
  helpful boolean,
  helpful_at timestamptz
);

create index if not exists support_bot_turns_created_idx on public.support_bot_turns (created_at desc);
create index if not exists support_bot_turns_conv_idx on public.support_bot_turns (conversation_id, turn_index);
create index if not exists support_bot_turns_cliente_idx on public.support_bot_turns (hecom_cliente_id, created_at desc);

alter table public.support_bot_turns enable row level security;
