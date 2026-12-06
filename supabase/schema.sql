begin;

create table if not exists public.voice_derby_rooms (
  code text primary key,
  created_at timestamptz not null default now(),
  phase text not null default 'lobby' check (phase in ('lobby', 'race', 'done')),
  round integer not null default 0,
  starts_at timestamptz,
  tick_at timestamptz,
  names text[] not null default array['번개', '바람', '샛별', '구름'],
  counts integer[] not null default array[0,0,0,0],
  distance double precision[] not null default array[0,0,0,0],
  power double precision[] not null default array[0,0,0,0],
  finish double precision[] not null default array[null,null,null,null]::double precision[]
);
alter table public.voice_derby_rooms add column if not exists revision bigint not null default 0;
create table if not exists public.voice_derby_hosts (
  code text primary key references public.voice_derby_rooms on delete cascade,
  secret uuid not null
);
create table if not exists public.voice_derby_players (
  code text not null references public.voice_derby_rooms on delete cascade,
  secret uuid not null,
  nickname text not null,
  team integer not null check (team between 1 and 4),
  power double precision not null default 0,
  pulse_at timestamptz,
  primary key (code, secret)
);
create unique index if not exists voice_derby_nickname on public.voice_derby_players (code, lower(nickname));

alter table public.voice_derby_rooms enable row level security;
alter table public.voice_derby_hosts enable row level security;
alter table public.voice_derby_players enable row level security;
revoke all on public.voice_derby_rooms, public.voice_derby_hosts, public.voice_derby_players from public, anon, authenticated;
grant select on public.voice_derby_rooms to anon, authenticated;
drop policy if exists voice_derby_public_scoreboard on public.voice_derby_rooms;
create policy voice_derby_public_scoreboard on public.voice_derby_rooms for select to anon, authenticated
  using (created_at > now() - interval '8 hours');

create or replace function public.voice_derby_create(p_secret uuid)
returns public.voice_derby_rooms
language plpgsql security definer set search_path = ''
as $$
declare r public.voice_derby_rooms; new_code text;
begin
  if p_secret is null then raise exception 'INVALID_HOST'; end if;
  select rooms.* into r from public.voice_derby_rooms rooms
    join public.voice_derby_hosts h using (code)
    where h.secret = p_secret and rooms.created_at > now() - interval '8 hours'
    order by rooms.created_at desc limit 1;
  if found then return r; end if;
  delete from public.voice_derby_rooms where created_at < now() - interval '8 hours';
  loop
    new_code := upper(left(replace(gen_random_uuid()::text, '-', ''), 8));
    insert into public.voice_derby_rooms(code) values (new_code)
      on conflict do nothing returning * into r;
    exit when found;
  end loop;
  insert into public.voice_derby_hosts(code, secret) values (new_code, p_secret);
  return r;
end;
$$;

create or replace function public.voice_derby_join(p_code text, p_secret uuid, p_nickname text)
returns table (nickname text, team integer)
language plpgsql security definer set search_path = ''
as $$
declare r public.voice_derby_rooms; clean_name text; assigned integer;
begin
  select * into r from public.voice_derby_rooms
    where code = p_code and created_at > now() - interval '8 hours' for update;
  if not found then raise exception 'ROOM_MISSING'; end if;
  return query select p.nickname, p.team from public.voice_derby_players p
    where p.code = p_code and p.secret = p_secret;
  if found then return; end if;
  if r.phase <> 'lobby' then raise exception 'WAIT_NEXT_RACE'; end if;
  if p_secret is null then raise exception 'INVALID_PLAYER'; end if;
  clean_name := btrim(regexp_replace(left(coalesce(p_nickname, ''), 100), '[[:space:][:cntrl:]]+', ' ', 'g'));
  if char_length(clean_name) not between 1 and 14 then raise exception 'INVALID_NAME'; end if;
  if exists(select 1 from public.voice_derby_players p where p.code = p_code and lower(p.nickname) = lower(clean_name))
    then raise exception 'NAME_IN_USE'; end if;
  select i into assigned from generate_subscripts(r.counts, 1) i order by r.counts[i], i limit 1;
  if r.counts[assigned] >= 12 then raise exception 'ROOM_FULL'; end if;
  insert into public.voice_derby_players(code, secret, nickname, team) values (p_code, p_secret, clean_name, assigned);
  r.counts[assigned] := r.counts[assigned] + 1;
  update public.voice_derby_rooms set counts = r.counts, revision = revision + 1 where code = p_code;
  return query select clean_name, assigned;
end;
$$;

create or replace function public.voice_derby_pulse(p_code text, p_secret uuid, p_round integer, p_power double precision)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare stamp timestamptz := clock_timestamp();
begin
  update public.voice_derby_players p
    set power = greatest(0::double precision, least(1::double precision, coalesce(p_power, 0))), pulse_at = stamp
    from public.voice_derby_rooms r
    where p.code = p_code and p.secret = p_secret and r.code = p.code and r.round = p_round
      and r.phase = 'race' and r.starts_at <= stamp and r.created_at > now() - interval '8 hours'
      and (p.pulse_at is null or p.pulse_at < stamp - interval '300 milliseconds');
  return found;
end;
$$;

create or replace function public.voice_derby_host(p_code text, p_secret uuid, p_action text, p_names text[] default null)
returns public.voice_derby_rooms
language plpgsql security definer set search_path = ''
as $$
declare
  r public.voice_derby_rooms;
  stamp timestamptz;
  delta double precision;
  previous double precision;
  speed double precision;
  team_power double precision;
  i integer;
  complete boolean := true;
begin
  if not exists(select 1 from public.voice_derby_hosts h where h.code = p_code and h.secret = p_secret)
    then raise exception 'INVALID_HOST'; end if;
  select * into r from public.voice_derby_rooms where code = p_code and created_at > now() - interval '8 hours' for update;
  if not found then raise exception 'ROOM_MISSING'; end if;
  stamp := clock_timestamp();

  if p_action = 'start' then
    if r.phase <> 'lobby' then return r; end if;
    if (select count(*) from unnest(r.counts) count where count > 0) < 2 then raise exception 'NEED_TEAMS'; end if;
    if p_names is null or coalesce(array_length(p_names, 1), 0) <> 4
      or exists(select 1 from unnest(p_names) n where n is null or char_length(btrim(n)) not between 1 and 14)
      then raise exception 'INVALID_NAMES'; end if;
    r.names := p_names;
    r.phase := 'race';
    r.round := r.round + 1;
    r.starts_at := stamp + interval '3 seconds';
    r.tick_at := r.starts_at;
  elsif p_action = 'reset' then
    r.phase := 'lobby';
    r.starts_at := null;
    r.tick_at := null;
    r.distance := array[0,0,0,0];
    r.power := array[0,0,0,0];
    r.finish := array[null,null,null,null]::double precision[];
    update public.voice_derby_players set power = 0, pulse_at = null where code = p_code;
  elsif p_action = 'tick' then
    if r.phase <> 'race' or stamp < r.tick_at + interval '180 milliseconds' then return r; end if;
    delta := least(1.2, extract(epoch from stamp - r.tick_at));
    previous := extract(epoch from stamp - r.starts_at) - delta;
    for i in 1..4 loop
      if r.counts[i] = 0 or r.finish[i] is not null then continue; end if;
      select coalesce(avg(case when p.pulse_at >= stamp - interval '1500 milliseconds' then p.power else 0 end), 0)
        into team_power from public.voice_derby_players p where p.code = p_code and p.team = i;
      r.power[i] := team_power;
      speed := 8 + 14 * team_power;
      if r.distance[i] + speed * delta >= 200 then
        r.finish[i] := previous + (200 - r.distance[i]) / speed;
        r.distance[i] := 200;
      else
        r.distance[i] := r.distance[i] + speed * delta;
        complete := false;
      end if;
    end loop;
    r.tick_at := stamp;
    if complete then r.phase := 'done'; end if;
  else
    raise exception 'INVALID_ACTION';
  end if;

  update public.voice_derby_rooms set phase = r.phase, round = r.round, starts_at = r.starts_at,
    tick_at = r.tick_at, names = r.names, distance = r.distance, power = r.power, finish = r.finish, revision = revision + 1
    where code = r.code returning * into r;
  return r;
end;
$$;

revoke all on function public.voice_derby_create(uuid), public.voice_derby_join(text,uuid,text),
  public.voice_derby_pulse(text,uuid,integer,double precision), public.voice_derby_host(text,uuid,text,text[]) from public;
grant execute on function public.voice_derby_create(uuid), public.voice_derby_join(text,uuid,text),
  public.voice_derby_pulse(text,uuid,integer,double precision), public.voice_derby_host(text,uuid,text,text[]) to anon, authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
      and schemaname = 'public' and tablename = 'voice_derby_rooms')
  then
    alter publication supabase_realtime add table public.voice_derby_rooms;
  end if;
end;
$$;
commit;
