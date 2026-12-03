-- Poprawka: zwiększa limit wielkości jednego rekordu synchronizacji (200 KB -> 3 MB).
-- Wklej całość w Supabase: SQL Editor -> New query -> Run. Dane nie są zmieniane.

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


revoke all on function public.sync_push(uuid, jsonb) from public, anon;
grant execute on function public.sync_push(uuid, jsonb) to authenticated;
