-- Run once in the portfolio database before running node backend/seed.js.
-- The Express API is the only data access layer. No direct browser grants.
begin;
create table if not exists public.admin_users (
 id uuid primary key references auth.users(id) on delete cascade,
 username text unique not null, recovery_email text unique not null,
 session_timeout integer default 30
);
create table if not exists public.profiles (
 id uuid primary key references auth.users(id) on delete cascade,
 profile_name text, profile_image_url text, theme text default 'dark'
);
create table if not exists public.activity_log (
 id uuid primary key default gen_random_uuid(), timestamp timestamptz default now(),
 action text, details text, ip_address text
);
create table if not exists public.settings (
 id uuid primary key default gen_random_uuid(), key text unique not null, value jsonb not null
);
create table if not exists public.hero (
 id uuid primary key default gen_random_uuid(), name text, tagline text, description text,
 avatar_url text, resume_url text, background_type text, background_url text, video_path text,
 overlay_color text, overlay_opacity numeric, brightness numeric, contrast numeric, blur numeric
);
create table if not exists public.about (
 id uuid primary key default gen_random_uuid(), title text, description text, college text,
 degree text, current_year text, cgpa numeric, location text, email text, phone text, image_url text
);
create table if not exists public.skills (
 id uuid primary key default gen_random_uuid(), name text, category text, icon_class text,
 color text, display_order integer default 0, is_visible boolean default true
);
create table if not exists public.projects (
 id uuid primary key default gen_random_uuid(), name text, category text, short_desc text, long_desc text,
 technologies text[], image_url text, github_link text, live_link text, completion_date text,
 status text default 'Completed', dev_stage text, expected_release text, progress_percent integer default 0,
 coming_soon boolean default false, expected_features text[], is_featured boolean default false,
 display_order integer default 0, is_visible boolean default true
);
create table if not exists public.uxi_projects (
 like public.projects including defaults including constraints, primary key(id), description text
);
create table if not exists public.timeline (
 id uuid primary key default gen_random_uuid(), title text, company text, description text,
 start_date text, end_date text, badge text, logo_url text, display_order integer default 0, is_visible boolean default true
);
create table if not exists public.certificates (
 id uuid primary key default gen_random_uuid(), title text, organization text, issue_date text,
 credential_link text, image_url text, display_order integer default 0, is_visible boolean default true
);
create table if not exists public.team_members (
 id uuid primary key default gen_random_uuid(), name text, role text, bio text, responsibilities text,
 skills text[], linkedin_link text, github_link text, photo_url text, display_order integer default 0
);
create table if not exists public.contact_settings (
 id uuid primary key default gen_random_uuid(), phone text, email text, location text
);
create table if not exists public.social_links (
 id uuid primary key default gen_random_uuid(), github text, linkedin text, whatsapp text
);
create table if not exists public.seo_settings (
 id uuid primary key default gen_random_uuid(), title text, description text, keywords text, image_url text, favicon_url text
);
create table if not exists public.media_library (
 id uuid primary key default gen_random_uuid(), name text, url text, size bigint, mtime timestamptz default now(),
 folder text default '', is_deleted boolean default false
);
do $$
declare t text;
begin
 foreach t in array array['admin_users','profiles','activity_log','settings','hero','about','skills','projects',
 'uxi_projects','timeline','certificates','team_members','contact_settings','social_links','seo_settings','media_library']
 loop
   execute format('alter table public.%I enable row level security', t);
   execute format('revoke all on public.%I from public, anon, authenticated', t);
   execute format('grant select, insert, update, delete on public.%I to service_role', t);
 end loop;
end $$;
-- Restore all included collections atomically. Keep credentials and backup history separate.
create or replace function public.restore_portfolio(snapshot jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare t text;
begin
 if jsonb_typeof(snapshot) is distinct from 'object' then raise exception 'Invalid snapshot'; end if;
 foreach t in array array['hero','about','skills','projects','uxi_projects','timeline','certificates',
 'team_members','contact_settings','social_links','seo_settings','media_library','settings']
 loop
   if not snapshot ? t then continue; end if;
   if jsonb_typeof(snapshot -> t) <> 'array' then raise exception 'Invalid collection %', t; end if;
   if t = 'settings' then
     delete from public.settings where key <> 'db_backups';
   else
     execute format('delete from public.%I', t);
   end if;
   execute format('insert into public.%I select * from jsonb_populate_recordset(null::public.%I, $1)',t,t)
     using snapshot -> t;
 end loop;
end $$;
revoke all on function public.restore_portfolio(jsonb) from public, anon, authenticated;
grant execute on function public.restore_portfolio(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
