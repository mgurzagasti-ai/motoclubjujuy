-- Local only. Existing ADMIN credentials are still checked by Next.js.
-- The Windows gateway accepts this context only on signed server requests.
-- No Auth accounts, business rows, memberships, policies or grants are changed.
begin;
set local role mcj_owner;
create or replace function app_private.request_is_admin() returns boolean
language sql stable security definer set search_path = pg_catalog, app_private as $$
  select coalesce(current_setting('app.trusted_admin', true) = 'true', false)
    or (app_private.subject_is_active() and exists (
      select 1 from app_private.user_roles where user_id = app_private.request_user_id() and role = 'admin'));
$$;
insert into app_private.schema_versions(version) values ('002-api-context') on conflict do nothing;
commit;
