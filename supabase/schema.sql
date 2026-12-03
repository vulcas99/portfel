-- =====================================================================
-- Domowy Portfel – schemat bazy dla synchronizacji (Supabase / Postgres)
-- Wklej CAŁY plik w Supabase: SQL Editor -> New query -> Run.
-- Można go uruchomić ponownie (jest idempotentny).
-- =====================================================================

-- ---------- Tabele ---------------------------------------------------

create table if not exists public.households (
  id           uuid primary key default gen_random_uuid(),
  name         text not null default 'Domowy Portfel',
  invite_code  text not null unique,
  max_members  int  not null default 2 check (max_members between 1 and 10),
  created_at   timestamptz not null default now()
);

create table if not exists public.members (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  household_id  uuid not null references public.households(id) on delete cascade,
  display_name  text not null,
  joined_at     timestamptz not null default now()
);
create index if not exists members_household_idx on public.members (household_id);

create sequence if not exists public.records_seq;

-- Wszystkie dane aplikacji (konta, transakcje, kategorie...) trzymane są w jednej,
-- uniwersalnej tabeli. Dzięki temu zmiana aplikacji nie wymaga zmiany bazy.
create table if not exists public.records (
  household_id  uuid   not null references public.households(id) on delete cascade,
  collection    text   not null,
  id            text   not null,
  version       int    not null default 1,
  data          jsonb  not null default '{}'::jsonb,
  deleted       boolean not null default false,
  seq           bigint not null default nextval('public.records_seq'),
  updated_at    timestamptz not null default now(),
  updated_by    uuid,
  primary key (household_id, collection, id)
);
create index if not exists records_seq_idx on public.records (household_id, seq);

-- ---------- Funkcje pomocnicze ---------------------------------------

create or replace function public.is_member(h uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from public.members m where m.user_id = auth.uid() and m.household_id = h);
$$;

-- ---------- Zabezpieczenia (RLS) -------------------------------------
-- Użytkownik widzi wyłącznie dane swojego gospodarstwa i NIE może nic zapisywać
-- bezpośrednio – zapis idzie tylko przez funkcję sync_push.

alter table public.households enable row level security;
alter table public.members    enable row level security;
alter table public.records    enable row level security;

drop policy if exists households_select on public.households;
create policy households_select on public.households for select to authenticated
  using (public.is_member(id));

drop policy if exists members_select on public.members;
create policy members_select on public.members for select to authenticated
  using (public.is_member(household_id));

drop policy if exists records_select on public.records;
create policy records_select on public.records for select to authenticated
  using (public.is_member(household_id));

revoke all on public.households, public.members, public.records from anon, authenticated, public;
grant select on public.households, public.members, public.records to authenticated;
-- kod zaproszenia widzą tylko członkowie, ale nie chcemy go zwracać zwykłym zapytaniem do anon
revoke all on sequence public.records_seq from anon, authenticated, public;

-- ---------- Gospodarstwo: tworzenie, dołączanie, wyjście -------------

create or replace function public.get_my_household()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  hid uuid;
  res jsonb;
begin
  if uid is null then raise exception 'Brak logowania' using errcode = '28000'; end if;
  select household_id into hid from public.members where user_id = uid;
  if hid is null then return null; end if;
  select jsonb_build_object(
    'household_id', h.id,
    'name', h.name,
    'invite_code', h.invite_code,
    'max_members', h.max_members,
    'me', uid,
    'members', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'display_name', m.display_name) order by m.joined_at)
      from public.members m where m.household_id = h.id
    ), '[]'::jsonb)
  ) into res
  from public.households h where h.id = hid;
  return res;
end;
$$;

create or replace function public.create_household(p_name text, p_display_name text)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  hid uuid;
  code text;
begin
  if uid is null then raise exception 'Brak logowania' using errcode = '28000'; end if;
  if exists (select 1 from public.members where user_id = uid) then
    raise exception 'To konto należy już do jakiegoś Portfela' using errcode = 'P0001';
  end if;
  code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
  insert into public.households (name, invite_code)
    values (coalesce(nullif(trim(p_name), ''), 'Domowy Portfel'), code)
    returning id into hid;
  insert into public.members (user_id, household_id, display_name)
    values (uid, hid, coalesce(nullif(trim(p_display_name), ''), 'Ja'));
  return public.get_my_household();
end;
$$;

create or replace function public.join_household(p_code text, p_display_name text)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  h public.households;
  cnt int;
begin
  if uid is null then raise exception 'Brak logowania' using errcode = '28000'; end if;
  if exists (select 1 from public.members where user_id = uid) then
    raise exception 'To konto należy już do jakiegoś Portfela' using errcode = 'P0001';
  end if;
  select * into h from public.households
    where invite_code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'))
    for update;
  if not found then raise exception 'Nieprawidłowy kod zaproszenia' using errcode = 'P0002'; end if;
  select count(*) into cnt from public.members where household_id = h.id;
  if cnt >= h.max_members then
    raise exception 'Ten Portfel ma już komplet osób (%)', h.max_members using errcode = 'P0003';
  end if;
  insert into public.members (user_id, household_id, display_name)
    values (uid, h.id, coalesce(nullif(trim(p_display_name), ''), 'Ja'));
  return public.get_my_household();
end;
$$;

create or replace function public.leave_household()
returns void
language plpgsql volatile security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  hid uuid;
begin
  if uid is null then raise exception 'Brak logowania' using errcode = '28000'; end if;
  select household_id into hid from public.members where user_id = uid;
  if hid is null then return; end if;
  delete from public.members where user_id = uid;
  -- gdy nikt nie został, kasujemy cały Portfel razem z danymi
  if not exists (select 1 from public.members where household_id = hid) then
    delete from public.households where id = hid;
  end if;
end;
$$;

-- ---------- Zapis zmian z urządzenia ---------------------------------
-- p_records: [{collection, id, base_version, data, deleted}, ...]
-- Zwraca dla każdego rekordu: ok (nowa wersja) albo conflict (ktoś zmienił go wcześniej –
-- aplikacja pobiera zmianę, scala i wysyła ponownie).

create or replace function public.sync_push(p_household uuid, p_records jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  item jsonb;
  cur public.records;
  base int;
  coll text;
  rid text;
  results jsonb := '[]'::jsonb;
begin
  if uid is null then raise exception 'Brak logowania' using errcode = '28000'; end if;
  if not public.is_member(p_household) then
    raise exception 'Brak dostępu do tego Portfela' using errcode = '42501';
  end if;
  if jsonb_typeof(p_records) <> 'array' then
    raise exception 'Nieprawidłowe dane' using errcode = '22023';
  end if;
  if jsonb_array_length(p_records) > 500 then
    raise exception 'Za dużo rekordów w jednej paczce' using errcode = '22023';
  end if;

  -- jedna paczka naraz na Portfel: kolejność seq = kolejność zatwierdzenia
  perform pg_advisory_xact_lock(hashtextextended(p_household::text, 0));

  for item in select * from jsonb_array_elements(p_records) loop
    coll := item->>'collection';
    rid  := item->>'id';
    base := coalesce((item->>'base_version')::int, 0);
    if coll is null or rid is null
       or coll not in ('accounts','transactions','categories','rules','imports','profiles','decisions','audit','settings') then
      raise exception 'Nieprawidłowy rekord: %', item::text using errcode = '22023';
    end if;
    if length(rid) > 100 or length(item::text) > 3000000 then
      raise exception 'Rekord jest za duży' using errcode = '22023';
    end if;

    select * into cur from public.records
      where household_id = p_household and collection = coll and id = rid for update;

    if not found then
      insert into public.records (household_id, collection, id, version, data, deleted, updated_by)
        values (p_household, coll, rid, 1,
                coalesce(item->'data', '{}'::jsonb), coalesce((item->>'deleted')::boolean, false), uid);
      results := results || jsonb_build_array(jsonb_build_object('collection', coll, 'id', rid, 'status', 'ok', 'version', 1));
    elsif cur.version = base then
      update public.records set
        version = cur.version + 1,
        data = coalesce(item->'data', '{}'::jsonb),
        deleted = coalesce((item->>'deleted')::boolean, false),
        seq = nextval('public.records_seq'),
        updated_at = now(),
        updated_by = uid
      where household_id = p_household and collection = coll and id = rid;
      results := results || jsonb_build_array(jsonb_build_object('collection', coll, 'id', rid, 'status', 'ok', 'version', cur.version + 1));
    else
      results := results || jsonb_build_array(jsonb_build_object('collection', coll, 'id', rid, 'status', 'conflict', 'version', cur.version));
    end if;
  end loop;

  return results;
end;
$$;

-- Funkcje może wywołać tylko zalogowany użytkownik (nie anonim).
revoke all on function public.is_member(uuid) from public, anon;
revoke all on function public.get_my_household() from public, anon;
revoke all on function public.create_household(text, text) from public, anon;
revoke all on function public.join_household(text, text) from public, anon;
revoke all on function public.leave_household() from public, anon;
revoke all on function public.sync_push(uuid, jsonb) from public, anon;
grant execute on function public.is_member(uuid) to authenticated;
grant execute on function public.get_my_household() to authenticated;
grant execute on function public.create_household(text, text) to authenticated;
grant execute on function public.join_household(text, text) to authenticated;
grant execute on function public.leave_household() to authenticated;
grant execute on function public.sync_push(uuid, jsonb) to authenticated;

-- ---------- Powiadomienia na żywo (Realtime) -------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'records') then
    alter publication supabase_realtime add table public.records;
  end if;
end $$;
