create table public.security_events (
  id uuid primary key default gen_random_uuid(),
  external_id text unique,
  occurred_at timestamptz not null default now(),
  ingested_at timestamptz not null default now(),
  source text not null check (source in ('application','edge','browser','historical','admin')),
  event_kind text not null check (length(event_kind)<=100),
  outcome text not null check (outcome in ('observed','success','rejected','limited','error','challenge')),
  ip inet,
  country text,
  region text,
  city text,
  method text,
  path text check (length(path)<=512),
  status_code integer,
  request_id text,
  actor_user_id text,
  attempted_email text check (length(attempted_email)<=254),
  identity_verified boolean not null default false,
  user_agent text check (length(user_agent)<=512),
  hostname text,
  duration_ms integer,
  rule_id text,
  firewall_action text,
  environment text not null default 'production',
  event_count integer not null default 1 check (event_count>0),
  note text check (length(note)<=1000)
);
create index security_events_time_idx on public.security_events(occurred_at desc);
create index security_events_ip_time_idx on public.security_events(ip,occurred_at desc);
create index security_events_email_time_idx on public.security_events(attempted_email,occurred_at desc);
create index security_events_source_time_idx on public.security_events(source,occurred_at desc);
alter table public.security_events enable row level security;
revoke all on public.security_events from public, anon, authenticated;
grant select,insert,delete on public.security_events to service_role;

-- Historical evidence and administrative actions are retained; routine traffic expires.
create function public.prune_security_events() returns bigint
language plpgsql security invoker set search_path='' as $$
declare affected bigint;
begin
  delete from public.security_events where occurred_at < now()-interval '90 days'
    and source not in ('historical','admin');
  get diagnostics affected = row_count;
  return affected;
end $$;
revoke all on function public.prune_security_events() from public,anon,authenticated;
grant execute on function public.prune_security_events() to service_role;

create function public.security_event_summary(p_since timestamptz,p_source text default null)
returns jsonb language sql stable security invoker set search_path='' as $$
with events as (
 select * from public.security_events where occurred_at>=greatest(p_since,now()-interval '90 days')
 and environment='production' and (p_source is null or source=p_source)
), ips as (
 select host(ip) as ip, sum(event_count) as total,
 sum(event_count) filter(where outcome in ('rejected','limited','error','challenge')) as rejected,
 count(distinct attempted_email) as emails,max(occurred_at) as last_seen,
 max(country) as country from events where ip is not null group by ip
 order by sum(event_count) desc limit 12
), hours as (
 select date_trunc('hour',occurred_at) as hour,sum(event_count) as total,
 sum(event_count) filter(where outcome in ('rejected','limited','error','challenge')) as rejected
 from events group by 1 order by 1
), countries as (
 select coalesce(country,'Sin datos') as country,sum(event_count) as total from events
 group by 1 order by 2 desc limit 10
)
select jsonb_build_object(
 'total',coalesce((select sum(event_count) from events),0),
 'rejected',coalesce((select sum(event_count) from events where outcome in ('rejected','limited','challenge')),0),
 'errors',coalesce((select sum(event_count) from events where outcome='error'),0),
 'ips',(select count(distinct ip) from events),
 'last_event',(select max(occurred_at) from events),
 'top_ips',coalesce((select jsonb_agg(ips) from ips),'[]'::jsonb),
 'hours',coalesce((select jsonb_agg(hours) from hours),'[]'::jsonb),
 'countries',coalesce((select jsonb_agg(countries) from countries),'[]'::jsonb));
$$;
revoke all on function public.security_event_summary(timestamptz,text) from public,anon,authenticated;
grant execute on function public.security_event_summary(timestamptz,text) to service_role;
