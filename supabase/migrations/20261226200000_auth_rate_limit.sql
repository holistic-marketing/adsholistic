-- Límite de intentos del login (ventana fija, atómico). Usa la tabla existente:
-- last_sent_at = inicio de la ventana, send_count = intentos dentro de ella.
-- Devuelve 0 si puede seguir, o los segundos que faltan para volver a intentar.
create or replace function public.consume_auth_rate_limit(
  p_key text, p_max integer, p_window_seconds integer
) returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_start timestamptz;
  v_count integer;
begin
  insert into public.hecom_otp_rate_limits as r (email, last_sent_at, send_count)
  values (p_key, now(), 1)
  on conflict (email) do update set
    last_sent_at = case when r.last_sent_at <= now() - make_interval(secs => p_window_seconds)
      then now() else r.last_sent_at end,
    send_count = case when r.last_sent_at <= now() - make_interval(secs => p_window_seconds)
      then 1 else r.send_count + 1 end
  returning last_sent_at, send_count into v_start, v_count;

  if v_count <= p_max then return 0; end if;
  return greatest(1, ceil(extract(epoch from (v_start + make_interval(secs => p_window_seconds) - now())))::integer);
end;
$$;

revoke all on function public.consume_auth_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_auth_rate_limit(text, integer, integer) to service_role;
