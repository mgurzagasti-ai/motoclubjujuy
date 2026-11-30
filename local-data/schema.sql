-- Etapa 1: esquema VACÍO para PostgreSQL local; no ejecutar en Supabase.
-- Se aplica con mcj_migration, que debe asumir explícitamente mcj_owner.
begin;
set local role mcj_owner;
revoke all on schema public from public;
create schema app_private authorization mcj_owner;
alter default privileges for role mcj_owner revoke execute on functions from public;
alter default privileges for role mcj_owner in schema public revoke all on tables from public;
alter default privileges for role mcj_owner in schema app_private revoke all on tables from public;

-- Referencias externas y autorización, nunca contraseñas, sesiones ni tokens.
create table app_private.auth_subjects (
  id uuid primary key,
  issuer text not null check (issuer ~ '^https://'),
  email_confirmed boolean not null default false,
  verified_at timestamptz,
  disabled_at timestamptz
);
create table app_private.user_roles (
  user_id uuid not null references app_private.auth_subjects(id) on delete restrict,
  role text not null check (role = 'admin'),
  granted_at timestamptz not null default now(),
  primary key (user_id, role)
);
create table app_private.schema_versions (
  version text primary key,
  installed_at timestamptz not null default now()
);

-- Las nueve tablas de negocio conservan nombres, claves y tipos del origen.
create table public.site_content (
  slug text primary key,
  nav_items jsonb not null default '[]'::jsonb,
  quienes text not null,
  fotos jsonb not null default '[]'::jsonb,
  events jsonb not null default '[]'::jsonb,
  novedades jsonb not null default '[]'::jsonb,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table public.garage_categories (
  slug text primary key check (slug ~ '^[a-z0-9-]{2,40}$'),
  label text not null check (char_length(label) between 2 and 60),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table public.garage_members (
  user_id uuid primary key references app_private.auth_subjects(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_at timestamptz not null default now(),
  reviewed_at timestamptz
);
create table public.garage_uploads (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references app_private.auth_subjects(id) on delete restrict,
  url text not null unique check (url ~ '^https://'),
  provider text not null,
  storage_key text not null,
  created_at timestamptz not null default now(),
  unique (provider, storage_key)
);
create table public.garage_listings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references app_private.auth_subjects(id) on delete restrict,
  title text not null check (char_length(title) between 4 and 120),
  description text not null check (char_length(description) between 10 and 3000),
  category_slug text not null references public.garage_categories(slug) on delete restrict,
  price numeric(12,2) check (price >= 0 and price <= 999999999),
  whatsapp text not null check (char_length(regexp_replace(whatsapp, '\D', '', 'g')) between 8 and 15),
  images jsonb not null default '[]'::jsonb check (jsonb_typeof(images) = 'array' and jsonb_array_length(images) between 1 and 5),
  status text not null default 'pending' check (status in ('pending','approved','rejected','hidden','sold')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz not null default now(),
  moderated_at timestamptz
);
create table public.garage_submission_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references app_private.auth_subjects(id) on delete restrict,
  created_at timestamptz not null default now()
);
create table public.event_registrations (
  id bigint generated always as identity primary key,
  event_id text not null,
  full_name text not null,
  email text,
  phone text,
  city text,
  notes text,
  created_at timestamptz not null default now()
);
-- event_id conserva el vínculo lógico con site_content.events; no se inventa una FK.
create table public.page_counters (
  slug text primary key,
  total_visits bigint not null default 0,
  updated_at timestamptz not null default now()
);
create table public.media_videos (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) between 1 and 120),
  description text not null default '' check (length(description) <= 2000),
  storage_key text not null unique check (storage_key = 'local/' || id::text),
  video_url text not null unique check (video_url ~ '^https://' or video_url ~ '^http://(localhost|127\.0\.0\.1):4310/videos/'),
  content_type text not null check (content_type in ('video/mp4','video/webm')),
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text check (sha256 ~ '^[a-f0-9]{64}$'),
  poster_key text,
  poster_url text check (poster_url is null or poster_url ~ '^https://' or poster_url ~ '^http://(localhost|127\.0\.0\.1):4310/video-posters/'),
  status text not null default 'uploading' check (status in ('uploading','ready')),
  published boolean not null default false,
  revision bigint not null default 1 check (revision >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (not published or (status = 'ready' and sha256 is not null and deleted_at is null)),
  check ((poster_key is null) = (poster_url is null))
);
create index garage_listings_public_idx on public.garage_listings (created_at desc) where status = 'approved';
create index garage_listings_owner_idx on public.garage_listings (owner_id, submitted_at desc);
create index garage_uploads_owner_idx on public.garage_uploads (owner_id, created_at desc);
create index garage_submission_events_owner_idx on public.garage_submission_events (owner_id, created_at desc);
create index media_videos_published_idx on public.media_videos (created_at desc) where published and status = 'ready' and deleted_at is null;

-- La conexión es privada del backend. Solo ese backend establece contexto después
-- de validar la sesión contra Supabase Auth. PostgreSQL no emite ni decodifica JWT.
create function app_private.request_user_id() returns uuid
language sql stable set search_path = pg_catalog as $$
  select nullif(current_setting('app.user_id', true), '')::uuid;
$$;
create function app_private.subject_is_active() returns boolean
language sql stable security definer set search_path = pg_catalog, app_private as $$
  select exists (select 1 from app_private.auth_subjects s
    where s.id = app_private.request_user_id() and s.disabled_at is null
      and s.issuer = nullif(current_setting('app.auth_issuer', true), ''));
$$;
create function app_private.request_is_admin() returns boolean
language sql stable security definer set search_path = pg_catalog, app_private as $$
  select coalesce(current_setting('app.trusted_admin', true) = 'true', false)
    or (app_private.subject_is_active() and exists (
      select 1 from app_private.user_roles where user_id = app_private.request_user_id() and role = 'admin'));
$$;
create function app_private.ensure_identity() returns void
language plpgsql security definer set search_path = pg_catalog, app_private as $$
declare subject_id uuid := app_private.request_user_id();
declare issuer_value text := nullif(current_setting('app.auth_issuer', true), '');
begin
  if subject_id is null or issuer_value is null or issuer_value !~ '^https://' then
    raise exception 'verified_supabase_identity_required' using errcode = '42501';
  end if;
  insert into app_private.auth_subjects (id, issuer, email_confirmed, verified_at)
    values (subject_id, issuer_value, current_setting('app.email_confirmed', true) = 'true', clock_timestamp())
  on conflict (id) do update set email_confirmed = excluded.email_confirmed, verified_at = excluded.verified_at
    where auth_subjects.issuer = excluded.issuer and auth_subjects.disabled_at is null;
  if not found then raise exception 'identity_disabled_or_wrong_issuer' using errcode = '42501'; end if;
end;
$$;
create function app_private.is_import_session() returns boolean
language sql stable set search_path = pg_catalog as $$
  select session_user = 'mcj_migration' and current_setting('app.import_mode', true) = 'true';
$$;
create function public.garage_member_is_approved(member_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, app_private as $$
  select exists (select 1 from public.garage_members m join app_private.auth_subjects s on s.id = m.user_id
    where m.user_id = member_id and m.status = 'approved' and s.disabled_at is null);
$$;

create function app_private.garage_member_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, app_private as $$
begin
  if app_private.is_import_session() then return new; end if;
  if tg_op = 'INSERT' then
    new.requested_at := now(); new.status := 'pending'; new.reviewed_at := null;
  else
    if new.user_id <> old.user_id or not app_private.request_is_admin() then
      raise exception 'garage_admin_required' using errcode = '42501';
    end if;
    if new.status = 'approved' and not exists (select 1 from app_private.auth_subjects
      where id = new.user_id and email_confirmed and disabled_at is null) then
      raise exception 'confirmed_supabase_email_required';
    end if;
    new.requested_at := old.requested_at; new.reviewed_at := clock_timestamp();
  end if;
  return new;
end;
$$;
create trigger garage_member_guard_trigger before insert or update on public.garage_members
for each row execute function app_private.garage_member_guard();

create function public.garage_upload_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, app_private as $$
declare admin_request boolean := app_private.request_is_admin();
declare recent_count integer;
begin
  if app_private.is_import_session() then return new; end if;
  if not admin_request and (new.owner_id is distinct from app_private.request_user_id()
    or not app_private.subject_is_active() or not public.garage_member_is_approved(new.owner_id)) then
    raise exception 'garage_member_not_approved' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if (new.id, new.owner_id, new.created_at) is distinct from (old.id, old.owner_id, old.created_at)
      or old.provider <> 'pending' or new.provider <> 'local' then
      raise exception 'garage_upload_immutable';
    end if;
    return new;
  end if;
  if not admin_request and new.provider <> 'pending' then raise exception 'garage_upload_reservation_required'; end if;
  if new.provider = 'pending' then
    if not public.garage_member_is_approved(new.owner_id) then raise exception 'garage_member_not_approved'; end if;
    perform pg_advisory_xact_lock(hashtextextended(new.owner_id::text, 901));
    select count(*) into recent_count from public.garage_uploads
      where owner_id = new.owner_id and created_at > now() - interval '1 hour';
    if recent_count >= 20 then raise exception 'garage_upload_limit'; end if;
  end if;
  new.created_at := now();
  return new;
end;
$$;
create trigger garage_upload_guard_trigger before insert or update on public.garage_uploads
for each row execute function public.garage_upload_guard();

create function public.garage_listing_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, app_private as $$
declare photo_url text;
declare recent_count integer;
declare active_count integer;
declare admin_request boolean := app_private.request_is_admin();
declare actor uuid := app_private.request_user_id();
begin
  if app_private.is_import_session() then return new; end if;
  if tg_op = 'UPDATE' and new.owner_id <> old.owner_id then raise exception 'garage_owner_immutable'; end if;
  if not admin_request and (actor is null or new.owner_id <> actor or not app_private.subject_is_active()
    or not public.garage_member_is_approved(actor)) then
    raise exception 'garage_owner_or_membership_invalid' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if not admin_request then new.status := 'pending'; end if;
    new.created_at := now(); new.submitted_at := now(); new.updated_at := now();
  else
    new.created_at := old.created_at; new.updated_at := clock_timestamp();
    if not admin_request then
      new.moderated_at := null;
      if new.status = 'sold' and old.status = 'approved' and
        (new.title,new.description,new.category_slug,new.price,new.whatsapp,new.images) is not distinct from
        (old.title,old.description,old.category_slug,old.price,old.whatsapp,old.images) then
        new.submitted_at := old.submitted_at; return new;
      end if;
      new.status := 'pending'; new.submitted_at := now();
    elsif (new.title,new.description,new.category_slug,new.price,new.whatsapp,new.images) is distinct from
      (old.title,old.description,old.category_slug,old.price,old.whatsapp,old.images) then
      new.status := 'pending'; new.moderated_at := null;
    end if;
  end if;
  for photo_url in select jsonb_array_elements_text(new.images) loop
    if not exists (select 1 from public.garage_uploads where owner_id = new.owner_id
      and url = photo_url and provider <> 'pending') then raise exception 'garage_photo_not_owned'; end if;
  end loop;
  if not admin_request then
    perform pg_advisory_xact_lock(hashtextextended(new.owner_id::text, 902));
    select count(*) into recent_count from public.garage_submission_events
      where owner_id = new.owner_id and created_at > now() - interval '1 hour';
    if recent_count >= 5 then raise exception 'garage_limit'; end if;
    if tg_op = 'INSERT' then
      select count(*) into active_count from public.garage_listings
        where owner_id = new.owner_id and status in ('pending','approved');
      if active_count >= 25 then raise exception 'garage_active_limit'; end if;
    end if;
    insert into public.garage_submission_events (owner_id) values (new.owner_id);
  end if;
  return new;
end;
$$;
create trigger garage_listing_guard_trigger before insert or update on public.garage_listings
for each row execute function public.garage_listing_guard();

-- RLS también para el propietario, con una política explícita para DDL/importación
-- y funciones SECURITY DEFINER. mcj_runtime nunca pertenece a mcj_owner.
do $$
declare name text;
begin
  foreach name in array array['site_content','garage_categories','garage_members','garage_uploads',
    'garage_listings','garage_submission_events','event_registrations','page_counters','media_videos'] loop
    execute format('alter table public.%I enable row level security', name);
    execute format('alter table public.%I force row level security', name);
    execute format('create policy schema_owner_access on public.%I to mcj_owner using (true) with check (true)', name);
  end loop;
end;
$$;
create policy content_admin on public.site_content to mcj_runtime
  using (app_private.request_is_admin()) with check (app_private.request_is_admin());
create policy categories_read on public.garage_categories for select to mcj_runtime using (active or app_private.request_is_admin());
create policy categories_admin on public.garage_categories for all to mcj_runtime
  using (app_private.request_is_admin()) with check (app_private.request_is_admin());
create policy members_read on public.garage_members for select to mcj_runtime
  using (app_private.request_is_admin() or (user_id = app_private.request_user_id() and app_private.subject_is_active()));
create policy members_request on public.garage_members for insert to mcj_runtime
  with check (user_id = app_private.request_user_id() and app_private.subject_is_active() and status = 'pending' and reviewed_at is null);
create policy members_admin on public.garage_members for update to mcj_runtime
  using (app_private.request_is_admin()) with check (app_private.request_is_admin());
create policy uploads_read on public.garage_uploads for select to mcj_runtime
  using (app_private.request_is_admin() or (owner_id = app_private.request_user_id() and app_private.subject_is_active()));
create policy uploads_insert on public.garage_uploads for insert to mcj_runtime
  with check (app_private.request_is_admin() or (owner_id = app_private.request_user_id() and public.garage_member_is_approved(owner_id) and provider = 'pending'));
create policy uploads_update on public.garage_uploads for update to mcj_runtime
  using (provider = 'pending' and (app_private.request_is_admin() or (owner_id = app_private.request_user_id() and public.garage_member_is_approved(owner_id))))
  with check (app_private.request_is_admin() or (owner_id = app_private.request_user_id() and public.garage_member_is_approved(owner_id) and provider = 'local'));
create policy uploads_remove_pending on public.garage_uploads for delete to mcj_runtime
  using (provider = 'pending' and (app_private.request_is_admin() or owner_id = app_private.request_user_id()));
create policy listings_read on public.garage_listings for select to mcj_runtime
  using ((status = 'approved' and public.garage_member_is_approved(owner_id)) or app_private.request_is_admin()
    or (owner_id = app_private.request_user_id() and app_private.subject_is_active()));
create policy listings_insert on public.garage_listings for insert to mcj_runtime
  with check (app_private.request_is_admin() or (owner_id = app_private.request_user_id() and public.garage_member_is_approved(owner_id) and status = 'pending'));
create policy listings_update on public.garage_listings for update to mcj_runtime
  using (app_private.request_is_admin() or (owner_id = app_private.request_user_id() and public.garage_member_is_approved(owner_id)))
  with check (app_private.request_is_admin() or (owner_id = app_private.request_user_id() and public.garage_member_is_approved(owner_id) and status in ('pending','sold')));
create policy listings_delete on public.garage_listings for delete to mcj_runtime
  using (app_private.request_is_admin() or (owner_id = app_private.request_user_id() and public.garage_member_is_approved(owner_id)));
create policy submission_events_read on public.garage_submission_events for select to mcj_runtime
  using (app_private.request_is_admin() or (owner_id = app_private.request_user_id() and app_private.subject_is_active()));
create policy registrations_create on public.event_registrations for insert to mcj_runtime with check (true);
create policy registrations_admin_read on public.event_registrations for select to mcj_runtime using (app_private.request_is_admin());
create policy counters_read on public.page_counters for select to mcj_runtime using (true);
create policy videos_read on public.media_videos for select to mcj_runtime
  using ((published and status = 'ready' and deleted_at is null) or app_private.request_is_admin());
create policy videos_admin on public.media_videos for all to mcj_runtime
  using (app_private.request_is_admin()) with check (app_private.request_is_admin());

create view public.site_content_public with (security_barrier = true) as
select slug,
  coalesce((select jsonb_agg(item order by ord) from jsonb_array_elements(nav_items) with ordinality a(item,ord) where item->'visible' is distinct from 'false'::jsonb), '[]'::jsonb) as nav_items,
  quienes,
  coalesce((select jsonb_agg(item order by ord) from jsonb_array_elements(fotos) with ordinality a(item,ord) where item->'published' is distinct from 'false'::jsonb), '[]'::jsonb) as fotos,
  coalesce((select jsonb_agg(item order by ord) from jsonb_array_elements(events) with ordinality a(item,ord) where item->'published' is distinct from 'false'::jsonb), '[]'::jsonb) as events,
  coalesce((select jsonb_agg(item order by ord) from jsonb_array_elements(novedades) with ordinality a(item,ord) where item->'published' is distinct from 'false'::jsonb), '[]'::jsonb) as novedades,
  settings, updated_at from public.site_content;

create function public.increment_page_visits(page_slug text) returns bigint
language plpgsql security definer set search_path = pg_catalog, public as $$
declare result bigint;
begin
  if page_slug is null or page_slug !~ '^[a-z0-9-]{1,60}$' then raise exception 'invalid_counter_slug'; end if;
  insert into public.page_counters (slug,total_visits) values (page_slug,1)
    on conflict (slug) do update set total_visits = page_counters.total_visits + 1, updated_at = now()
    returning total_visits into result;
  return result;
end;
$$;

grant usage on schema public, app_private to mcj_runtime;
grant select,insert,update,delete on public.site_content,public.garage_categories,public.garage_listings,public.media_videos to mcj_runtime;
grant select on public.site_content_public,public.garage_members,public.garage_uploads,public.garage_submission_events,public.page_counters,public.event_registrations to mcj_runtime;
grant insert (user_id) on public.garage_members to mcj_runtime;
grant update (status,reviewed_at) on public.garage_members to mcj_runtime;
grant insert on public.garage_uploads to mcj_runtime;
grant update (url,provider,storage_key) on public.garage_uploads to mcj_runtime;
grant delete on public.garage_uploads to mcj_runtime;
grant insert (event_id,full_name,email,phone,city,notes) on public.event_registrations to mcj_runtime;
grant usage on sequence public.event_registrations_id_seq to mcj_runtime;
grant execute on function app_private.request_user_id(),app_private.subject_is_active(),app_private.request_is_admin(),app_private.ensure_identity(),public.garage_member_is_approved(uuid),public.increment_page_visits(text) to mcj_runtime;

insert into app_private.schema_versions (version) values ('001-local-empty');
commit;
