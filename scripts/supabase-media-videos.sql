-- PREPARADO, NO EJECUTADO. Aplicar primero en un proyecto de DESARROLLO autorizado.
-- Solo catálogo y referencias: los bytes de video permanecen en C:\MotoClubMedia.
begin;
create table if not exists public.media_videos (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) between 1 and 120),
  description text not null default '' check (length(description) <= 2000),
  storage_key text not null unique check (storage_key = 'local/' || id::text),
  video_url text not null unique check (video_url ~ '^https://' or video_url ~ '^http://(localhost|127\.0\.0\.1):4310/videos/'),
  content_type text not null check (content_type in ('video/mp4', 'video/webm')),
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text check (sha256 ~ '^[a-f0-9]{64}$'),
  poster_key text,
  poster_url text check (poster_url is null or poster_url ~ '^https://' or poster_url ~ '^http://(localhost|127\.0\.0\.1):4310/video-posters/'),
  status text not null default 'uploading' check (status in ('uploading', 'ready')),
  published boolean not null default false,
  revision bigint not null default 1 check (revision >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (not published or (status = 'ready' and sha256 is not null and deleted_at is null)),
  check ((poster_key is null) = (poster_url is null))
);
create index if not exists media_videos_published_idx on public.media_videos (created_at desc)
  where published and status = 'ready' and deleted_at is null;
alter table public.media_videos enable row level security;
revoke all on public.media_videos from public, anon, authenticated;
grant select on public.media_videos to anon, authenticated;
grant all on public.media_videos to service_role;
drop policy if exists "published videos only" on public.media_videos;
create policy "published videos only" on public.media_videos for select to anon, authenticated
  using (published and status = 'ready' and deleted_at is null);
-- No políticas de INSERT/UPDATE/DELETE para visitantes o socios.
-- ADMIN se verifica en Next; la clave service_role permanece solo en el servidor.
comment on table public.media_videos is 'Catálogo de videos locales. Mutaciones exclusivamente desde las rutas ADMIN.';
commit;
