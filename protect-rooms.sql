begin;

alter table public.shared_rooms enable row level security;
revoke all on public.shared_rooms from public, anon, authenticated;
alter table public.shared_rooms add column if not exists invite_hash bytea;
alter table public.shared_rooms add column if not exists revision bigint not null default 0;
alter table public.shared_rooms add column if not exists public_created_at timestamptz;

create or replace function public.tracker_room(
  action text,
  room text,
  token text,
  snapshot jsonb default null,
  expected_revision bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  key_hash bytea;
  room_payload jsonb;
  room_revision bigint;
begin
  if room is null or char_length(room) not between 1 and 120
    or token is null or token !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid room or invitation';
  end if;
  key_hash := pg_catalog.sha256(pg_catalog.convert_to(token, 'UTF8'));

  if action in ('create', 'save') and (
    snapshot is null or jsonb_typeof(snapshot -> 'tasks') is distinct from 'array'
    or pg_column_size(snapshot) > 1000000
  ) then
    raise exception 'Invalid or oversized task list' using errcode = '22023';
  end if;

  case action
    when 'create' then
      -- Serialize room creation so simultaneous requests share the same quota.
      perform pg_catalog.pg_advisory_xact_lock(180154217, 1);
      if (select count(*) from public.shared_rooms where public_created_at is not null) >= 100
        or (select count(*) from public.shared_rooms
            where public_created_at >= statement_timestamp() - interval '1 hour') >= 5 then
        raise sqlstate 'PT429' using message = 'Room creation quota reached';
      end if;
      insert into public.shared_rooms as r (room_id, invite_hash, payload, updated_at, public_created_at)
      values (room, key_hash, snapshot, now(), statement_timestamp())
      on conflict (room_id) do nothing
      returning r.payload, r.revision into room_payload, room_revision;
      if not found then raise exception 'Room name already in use'; end if;
    when 'read' then
      select r.payload, r.revision into room_payload, room_revision
      from public.shared_rooms as r
      where r.room_id = room and r.invite_hash = key_hash;
      if not found then raise exception 'Room or invitation unavailable'; end if;
    when 'save' then
      update public.shared_rooms as r
      set payload = snapshot, revision = r.revision + 1, updated_at = now()
      where r.room_id = room and r.invite_hash = key_hash
        and r.revision = expected_revision
      returning r.payload, r.revision into room_payload, room_revision;
      if not found then raise exception 'Room changed or invitation unavailable'; end if;
    else
      raise exception 'Unknown room action';
  end case;
  return jsonb_build_object('payload', room_payload, 'revision', room_revision);
end;
$$;

revoke all on function public.tracker_room(text,text,text,jsonb,bigint) from public;
grant execute on function public.tracker_room(text,text,text,jsonb,bigint) to anon, authenticated;

commit;
