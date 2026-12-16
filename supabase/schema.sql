-- ==========================================================================
-- BORDZZ — Espace client : la base de données des retours sur les montages
--
-- À coller dans Supabase : SQL Editor → New query → coller → Run.
-- On peut le relancer sans danger : il ne supprime aucune donnée.
--
-- Ce qui protège les données : les règles « RLS » plus bas. La clé publique
-- du site ne donne accès qu'à ce que ces règles autorisent :
--   - l'équipe BORDZZ (table team) voit et gère tous les projets ;
--   - un client ne voit que les projets où son email est invité ;
--   - le code du projet n'est jamais lisible, il est seulement vérifié ;
--   - envoyer un tour de retours ou valider une version passe par des
--     fonctions du serveur qui vérifient le code, le nombre de tours et
--     limitent les essais : impossible de contourner depuis le navigateur ;
--   - l'équipe doit valider un code de son appli d'authentification (double
--     authentification, TOTP) : sans ce code, un compte de l'équipe n'a aucun
--     droit, même avec l'accès à sa boîte mail ou son mot de passe.
--
-- Les mails (nouvelle version, retours reçus, validation, accusés de
-- réception) partent de la base par Resend : voir la partie « Mails » en bas.
-- ==========================================================================

create extension if not exists pgcrypto with schema extensions;

-- --------------------------------------------------------------------------
-- Tables
-- --------------------------------------------------------------------------

-- L'équipe BORDZZ : accès à tous les projets
create table if not exists public.team (
  email text primary key check (email = lower(email)),
  name text not null
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(title) between 1 and 200),
  client_name text not null check (length(client_name) between 1 and 200),
  rounds_allowed int not null default 3 check (rounds_allowed between 0 and 20),
  code_hash text not null,
  approved_version int,
  approved_at timestamptz,
  approved_by_email text,
  approved_by_name text,
  created_at timestamptz not null default now()
);
-- Livraison : le lien des fichiers finaux, collé par l'équipe après la validation
alter table public.projects add column if not exists delivery_url text;
alter table public.projects add column if not exists delivered_at timestamptz;

-- Les personnes du client invitées sur un projet
create table if not exists public.project_members (
  project_id uuid not null references public.projects(id) on delete cascade,
  email text not null check (email = lower(email) and email like '%_@_%'),
  name text not null default '',
  primary key (project_id, email)
);

create table if not exists public.versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  n int not null check (n > 0),
  note text not null default '',
  video text not null, -- identifiant Bunny Stream, ou adresse d'une vidéo (.mp4 / .m3u8)
  created_at timestamptz not null default now(),
  unique (project_id, n)
);

create table if not exists public.rounds (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  n int not null,
  version_n int not null,
  sent_at timestamptz not null default now(),
  sent_by_email text not null,
  sent_by_name text not null default '',
  cancelled_at timestamptz,
  cancelled_by_email text
);
-- Vidéo : un identifiant Bunny, une adresse https ou un fichier du site ; jamais une adresse « javascript: », « data: »…
-- (not valid : les versions déjà en ligne ne sont pas revérifiées)
alter table public.versions drop constraint if exists versions_video_safe;
alter table public.versions add constraint versions_video_safe
  check (length(video) <= 2000 and video ~* '^(https://[^\s<>"]+|[^\s<>":]+)$') not valid;

-- Photos : une version peut être une vidéo, une série de photos, ou les deux.
-- photos = [{ path, w, h, name }], fichiers dans le stockage privé « review-photos » (dossier = id du projet)
alter table public.versions alter column video drop not null;
alter table public.versions add column if not exists photos jsonb not null default '[]'::jsonb;
alter table public.versions drop constraint if exists versions_photos_ok;
alter table public.versions add constraint versions_photos_ok
  check (jsonb_typeof(photos) = 'array' and jsonb_array_length(photos) <= 200 and pg_column_size(photos) < 200000) not valid;
alter table public.versions drop constraint if exists versions_has_media;
alter table public.versions add constraint versions_has_media
  check (video is not null or jsonb_array_length(photos) > 0) not valid;

-- Un seul tour (non annulé) par version
create unique index if not exists rounds_one_per_version on public.rounds (project_id, version_n) where cancelled_at is null;

create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  version_n int not null,
  t numeric(10, 3) not null check (t >= 0),
  body text not null check (length(body) between 1 and 4000),
  ink jsonb check (ink is null or (jsonb_typeof(ink) = 'array' and pg_column_size(ink) < 200000)),
  role text not null check (role in ('client', 'team')),
  state text not null default 'draft' check (state in ('draft', 'sent')),
  round_n int,
  resolved boolean not null default false,
  author_email text not null default '',
  author_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists comments_project on public.comments (project_id, version_n);
-- Commentaire sur une photo de la version : son numéro (0 = la première) ; null = sur la vidéo, au temps t
alter table public.comments add column if not exists photo int;
alter table public.comments drop constraint if exists comments_photo_ok;
alter table public.comments add constraint comments_photo_ok check (photo is null or photo between 0 and 199) not valid;

create table if not exists public.replies (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.comments(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  body text not null check (length(body) between 1 and 4000),
  role text not null default 'team' check (role in ('client', 'team')),
  author_email text not null default '',
  author_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists replies_comment on public.replies (comment_id);

-- Essais de code ratés (pour bloquer après 5 erreurs en 15 minutes)
create table if not exists public.code_attempts (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.projects(id) on delete cascade,
  email text not null,
  at timestamptz not null default now()
);

-- --------------------------------------------------------------------------
-- Fonctions utiles (qui suis-je, ai-je accès, où en est le projet)
-- --------------------------------------------------------------------------

create or replace function public.me() returns text
language sql stable as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

-- Réglages de sécurité (à modifier ici si besoin, puis relancer ce fichier).
--   team_mfa : true = l'équipe doit valider le code de son appli d'authentification.
--   En cas de souci (téléphone perdu…), on peut supprimer le facteur de la personne
--   dans Supabase → Authentication → Users ; elle en recréera un à la connexion suivante.
--   team_mfa_days : au bout de ce nombre de jours, il faut se reconnecter et redonner le code.
--   Une session volée (ordinateur perdu, extension piégée…) ne sert donc pas indéfiniment.
create or replace function public._security_conf() returns jsonb
language sql immutable as $$
  select jsonb_build_object('team_mfa', true, 'team_mfa_days', 14)
$$;

-- Le code de l'appli a-t-il été donné il y a moins de team_mfa_days jours ? (date inscrite dans le jeton signé par Supabase)
create or replace function public._mfa_fresh() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    to_timestamp(max(case when a ->> 'method' = 'totp' and a ->> 'timestamp' ~ '^\d{9,11}$' then (a ->> 'timestamp')::bigint end))
      > now() - make_interval(days => coalesce((public._security_conf() ->> 'team_mfa_days')::int, 14)),
    true)
  from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) a
  where jsonb_typeof(a) = 'object'
$$;

-- Connexion par mot de passe ? Les clients n'en ont jamais (ils entrent par le lien ou le code reçu par mail).
-- Sans cette règle, quelqu'un pourrait créer d'avance le compte d'un client avec son propre mot de passe,
-- attendre que le client confirme l'adresse, puis entrer à sa place.
create or replace function public._by_password() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) a
    where a = '"password"'::jsonb or (jsonb_typeof(a) = 'object' and a ->> 'method' = 'password'))
$$;

create or replace function public.is_team() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.team where email = public.me())
    and (not coalesce((public._security_conf() ->> 'team_mfa')::boolean, true)
         or (coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2' and public._mfa_fresh()))
$$;

-- Pour l'écran de connexion : fait-on partie de l'équipe, et le code de l'appli est-il encore à valider ?
create or replace function public.team_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'team', exists (select 1 from public.team where email = public.me()),
    'name', (select name from public.team where email = public.me()),
    'mfa_required', coalesce((public._security_conf() ->> 'team_mfa')::boolean, true),
    'aal', coalesce(auth.jwt() ->> 'aal', 'aal1'),
    'mfa_expired', coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2' and not public._mfa_fresh()
  )
$$;

create or replace function public.is_member(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.project_members where project_id = p and email = public.me())
    -- (l'équipe et les comptes de test test-…@bordzz.fr ont un mot de passe, pas les clients)
    and (not public._by_password() or public.me() ~ '^test-[^@]*@bordzz\.fr$'
         or exists (select 1 from public.team where email = public.me()))
$$;

create or replace function public.my_name(p uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select nullif(name, '') from public.team where email = public.me()),
    (select nullif(name, '') from public.project_members where project_id = p and email = public.me()),
    split_part(public.me(), '@', 1)
  )
$$;

create or replace function public.latest_version(p uuid) returns int
language sql stable security definer set search_path = public as $$
  select case when public.is_team() or public.is_member(p)
    then (select coalesce(max(n), 0) from public.versions where project_id = p) end
$$;

create or replace function public.rounds_used(p uuid) returns int
language sql stable security definer set search_path = public as $$
  select case when public.is_team() or public.is_member(p)
    then (select count(*)::int from public.rounds where project_id = p and cancelled_at is null) end
$$;

-- Nombre de brouillons de la personne connectée sur un projet (limite anti-spam)
create or replace function public.my_draft_count(p uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.comments where project_id = p and author_email = public.me() and state = 'draft'
$$;

-- Le client peut-il encore commenter la version en cours ?
create or replace function public.client_can_comment(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_member(p)
    and public.latest_version(p) > 0
    and not exists (select 1 from public.projects where id = p and approved_version is not null)
    and not exists (select 1 from public.rounds where project_id = p and version_n = public.latest_version(p) and cancelled_at is null)
    and public.rounds_used(p) < (select rounds_allowed from public.projects where id = p)
$$;

-- --------------------------------------------------------------------------
-- Signature automatique : l'auteur est celui qui est connecté, pas ce que le
-- navigateur prétend
-- --------------------------------------------------------------------------

create or replace function public.sign_comment() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.author_email := public.me();
  new.author_name := public.my_name(new.project_id);
  new.created_at := now();
  return new;
end $$;
drop trigger if exists sign_comment on public.comments;
create trigger sign_comment before insert on public.comments for each row execute function public.sign_comment();

create or replace function public.sign_reply() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select project_id into new.project_id from public.comments where id = new.comment_id;
  new.author_email := public.me();
  new.author_name := public.my_name(new.project_id);
  new.role := case when public.is_team() then 'team' else 'client' end;
  new.created_at := now();
  return new;
end $$;
drop trigger if exists sign_reply on public.replies;
create trigger sign_reply before insert on public.replies for each row execute function public.sign_reply();

-- --------------------------------------------------------------------------
-- Droits et règles (RLS)
-- --------------------------------------------------------------------------

alter table public.team enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.versions enable row level security;
alter table public.rounds enable row level security;
alter table public.comments enable row level security;
alter table public.replies enable row level security;
alter table public.code_attempts enable row level security;

revoke all on public.team, public.projects, public.project_members, public.versions,
  public.rounds, public.comments, public.replies, public.code_attempts from anon, authenticated;

-- L'équipe
grant select on public.team to authenticated;
drop policy if exists team_read on public.team;
create policy team_read on public.team for select to authenticated using (public.is_team());

-- Les projets : le code (code_hash) n'est jamais lisible
grant select (id, title, client_name, rounds_allowed, approved_version, approved_at, approved_by_email, approved_by_name, created_at,
  delivery_url, delivered_at)
  on public.projects to authenticated;
grant update (title, client_name, rounds_allowed) on public.projects to authenticated;
grant delete on public.projects to authenticated;
drop policy if exists projects_read on public.projects;
create policy projects_read on public.projects for select to authenticated using (public.is_team() or public.is_member(id));
drop policy if exists projects_team_update on public.projects;
create policy projects_team_update on public.projects for update to authenticated using (public.is_team()) with check (public.is_team());
drop policy if exists projects_team_delete on public.projects;
create policy projects_team_delete on public.projects for delete to authenticated using (public.is_team());

-- Les invités
grant select, insert, delete on public.project_members to authenticated;
grant update (name) on public.project_members to authenticated;
drop policy if exists members_read on public.project_members;
create policy members_read on public.project_members for select to authenticated using (public.is_team() or public.is_member(project_id));
drop policy if exists members_team_insert on public.project_members;
create policy members_team_insert on public.project_members for insert to authenticated with check (public.is_team());
drop policy if exists members_team_update on public.project_members;
create policy members_team_update on public.project_members for update to authenticated using (public.is_team()) with check (public.is_team());
drop policy if exists members_team_delete on public.project_members;
create policy members_team_delete on public.project_members for delete to authenticated using (public.is_team());

-- Les versions (ajout par add_version(), pour numéroter sans trou)
grant select, delete on public.versions to authenticated;
grant update (note, video) on public.versions to authenticated;
drop policy if exists versions_read on public.versions;
create policy versions_read on public.versions for select to authenticated using (public.is_team() or public.is_member(project_id));
drop policy if exists versions_team_update on public.versions;
create policy versions_team_update on public.versions for update to authenticated using (public.is_team()) with check (public.is_team());
drop policy if exists versions_team_delete on public.versions;
create policy versions_team_delete on public.versions for delete to authenticated using (public.is_team());

-- Les tours : lecture seule (on les crée et on les annule par des fonctions)
grant select on public.rounds to authenticated;
drop policy if exists rounds_read on public.rounds;
create policy rounds_read on public.rounds for select to authenticated using (public.is_team() or public.is_member(project_id));

-- Les commentaires
grant select, insert, delete on public.comments to authenticated;
grant update (body, ink, t, resolved) on public.comments to authenticated;
drop policy if exists comments_read on public.comments;
-- L'équipe ne voit les commentaires du client qu'une fois envoyés ; le client voit les brouillons de son équipe
create policy comments_read on public.comments for select to authenticated using (
  (public.is_team() and state = 'sent')
  or (public.is_member(project_id) and (state = 'sent' or role = 'client'))
);
drop policy if exists comments_client_insert on public.comments;
create policy comments_client_insert on public.comments for insert to authenticated with check (
  role = 'client' and state = 'draft' and round_n is null and resolved = false
  and version_n = public.latest_version(project_id)
  and public.client_can_comment(project_id)
  and public.my_draft_count(project_id) < 300
);
drop policy if exists comments_team_insert on public.comments;
create policy comments_team_insert on public.comments for insert to authenticated with check (
  public.is_team() and role = 'team' and state = 'sent' and round_n is null
  and version_n between 1 and public.latest_version(project_id)
);
drop policy if exists comments_client_update on public.comments;
create policy comments_client_update on public.comments for update to authenticated
  using (role = 'client' and state = 'draft' and author_email = public.me() and public.client_can_comment(project_id))
  with check (state = 'draft' and resolved = false and author_email = public.me());
drop policy if exists comments_team_update on public.comments;
create policy comments_team_update on public.comments for update to authenticated
  using (public.is_team() and state = 'sent') with check (public.is_team());
drop policy if exists comments_client_delete on public.comments;
create policy comments_client_delete on public.comments for delete to authenticated
  using (role = 'client' and state = 'draft' and author_email = public.me() and public.is_member(project_id));
drop policy if exists comments_team_delete on public.comments;
create policy comments_team_delete on public.comments for delete to authenticated
  using (public.is_team() and (role = 'team' or state = 'sent'));

-- Les réponses (l'équipe répond aux commentaires envoyés)
grant select, insert, delete on public.replies to authenticated;
drop policy if exists replies_read on public.replies;
create policy replies_read on public.replies for select to authenticated using (public.is_team() or public.is_member(project_id));
drop policy if exists replies_team_insert on public.replies;
create policy replies_team_insert on public.replies for insert to authenticated with check (
  public.is_team() and exists (select 1 from public.comments c where c.id = comment_id and c.state = 'sent')
);
drop policy if exists replies_team_delete on public.replies;
create policy replies_team_delete on public.replies for delete to authenticated using (public.is_team());

-- code_attempts : aucun accès direct (utilisé seulement par les fonctions ci-dessous)

-- --------------------------------------------------------------------------
-- Actions qui engagent : vérifiées par le serveur
-- --------------------------------------------------------------------------

-- Vérifie le code du projet et limite les essais. Renvoie null si c'est bon, sinon le message à afficher.
create or replace function public._check_code(p uuid, p_code text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  h text;
  fails int;
  fails_day int;
begin
  -- Le projet est verrouillé jusqu'à la fin de l'action : des essais envoyés tous en même temps passent un par un,
  -- et une version ne peut pas arriver au milieu d'une validation
  select code_hash into h from public.projects where id = p for update;
  select count(*) filter (where at > now() - interval '15 minutes'), count(*) into fails, fails_day from public.code_attempts
    where project_id = p and email = public.me() and at > now() - interval '1 day';
  if fails_day >= 20 then
    return 'Trop d''essais aujourd''hui : demandez le code à l''équipe BORDZZ.';
  end if;
  if fails >= 5 then
    return 'Trop d''essais : réessayez dans quelques minutes.';
  end if;
  if h is null or extensions.crypt(coalesce(p_code, ''), h) <> h then
    insert into public.code_attempts (project_id, email) values (p, public.me());
    return 'Ce n''est pas le bon code.';
  end if;
  return null;
end $$;

-- Le client envoie ses brouillons : un tour de retours est utilisé
create or replace function public.send_round(p uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  err text;
  v int;
  k int;
  n int;
begin
  if not public.is_member(p) then
    return jsonb_build_object('ok', false, 'error', 'Vous n''avez pas accès à ce projet.');
  end if;
  err := public._check_code(p, p_code);
  if err is not null then
    return jsonb_build_object('ok', false, 'error', err);
  end if;
  if not public.client_can_comment(p) then
    return jsonb_build_object('ok', false, 'error', 'Aucun tour de retours n''est disponible sur cette version.');
  end if;
  v := public.latest_version(p);
  select count(*) into k from public.comments where project_id = p and version_n = v and role = 'client' and state = 'draft';
  if k = 0 then
    return jsonb_build_object('ok', false, 'error', 'Aucun commentaire à envoyer.');
  end if;
  n := public.rounds_used(p) + 1;
  insert into public.rounds (project_id, n, version_n, sent_by_email, sent_by_name)
    values (p, n, v, public.me(), public.my_name(p));
  update public.comments set state = 'sent', round_n = n, created_at = now()
    where project_id = p and version_n = v and role = 'client' and state = 'draft';
  perform public._notify('round', p, jsonb_build_object('n', n, 'v', v, 'count', k));
  return jsonb_build_object('ok', true, 'round', n, 'count', k);
end $$;

-- Le client valide la version en cours. p_version : celle qu'il a sous les yeux (si une autre vient d'arriver, on refuse)
drop function if exists public.approve_version(uuid, text);
create or replace function public.approve_version(p uuid, p_code text, p_version int default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  err text;
  v int;
begin
  if not public.is_member(p) then
    return jsonb_build_object('ok', false, 'error', 'Vous n''avez pas accès à ce projet.');
  end if;
  err := public._check_code(p, p_code);
  if err is not null then
    return jsonb_build_object('ok', false, 'error', err);
  end if;
  if exists (select 1 from public.projects where id = p and approved_version is not null) then
    return jsonb_build_object('ok', false, 'error', 'Ce projet est déjà validé.');
  end if;
  v := public.latest_version(p);
  if p_version is not null and p_version <> v then
    return jsonb_build_object('ok', false, 'error', 'La V' || v || ' vient d''arriver : rechargez la page et regardez-la avant de valider.');
  end if;
  if v = 0 then
    return jsonb_build_object('ok', false, 'error', 'Aucune version à valider.');
  end if;
  update public.projects
    set approved_version = v, approved_at = now(), approved_by_email = public.me(), approved_by_name = public.my_name(p)
    where id = p;
  delete from public.comments where project_id = p and role = 'client' and state = 'draft';
  perform public._notify('approve', p, jsonb_build_object('v', v));
  return jsonb_build_object('ok', true, 'version', v);
end $$;

-- Création d'un projet (cœur commun) : appelée par l'équipe (create_project) ou par l'acceptation d'un devis
create or replace function public._create_project_core(p_title text, p_client text, p_rounds int, p_code text, p_members jsonb)
returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  pid uuid;
  m jsonb;
begin
  if length(coalesce(trim(p_code), '')) < 6 then raise exception 'Le code du projet doit faire au moins 6 caractères.'; end if;
  insert into public.projects (title, client_name, rounds_allowed, code_hash)
    values (trim(p_title), trim(p_client), coalesce(p_rounds, 3), extensions.crypt(trim(p_code), extensions.gen_salt('bf', 10)))
    returning id into pid;
  for m in select * from jsonb_array_elements(coalesce(p_members, '[]'::jsonb)) loop
    if coalesce(trim(m ->> 'email'), '') <> '' then
      insert into public.project_members (project_id, email, name)
        values (pid, lower(trim(m ->> 'email')), coalesce(trim(m ->> 'name'), ''))
        on conflict do nothing;
    end if;
  end loop;
  return pid;
end $$;

-- L'équipe crée un projet (avec son code, et les emails du client invités)
create or replace function public.create_project(p_title text, p_client text, p_rounds int, p_code text, p_members jsonb)
returns uuid
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  return public._create_project_core(p_title, p_client, p_rounds, p_code, p_members);
end $$;

-- L'équipe change le code d'un projet
create or replace function public.set_project_code(p uuid, p_code text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if length(coalesce(trim(p_code), '')) < 6 then raise exception 'Le code du projet doit faire au moins 6 caractères.'; end if;
  update public.projects set code_hash = extensions.crypt(trim(p_code), extensions.gen_salt('bf', 10)) where id = p;
  delete from public.code_attempts where project_id = p;
end $$;

-- L'équipe met en ligne une nouvelle version (numérotée automatiquement) : une vidéo, des photos, ou les deux.
-- Les photos sont déjà dans le stockage « review-photos », dans le dossier du projet : on vérifie chacune.
create or replace function public.add_version_media(p uuid, p_video text, p_photos jsonb, p_note text) returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  v text := nullif(trim(coalesce(p_video, '')), '');
  ph jsonb := '[]'::jsonb;
  e jsonb;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if p_photos is not null and jsonb_typeof(p_photos) <> 'array' then raise exception 'Liste de photos invalide.'; end if;
  if jsonb_array_length(coalesce(p_photos, '[]'::jsonb)) > 200 then raise exception '200 photos au plus par version.'; end if;
  for e in select x from jsonb_array_elements(coalesce(p_photos, '[]'::jsonb)) x loop
    if jsonb_typeof(e) <> 'object'
      or coalesce(e ->> 'path', '') !~ ('^' || p::text || '/[0-9a-f-]{36}\.jpg$')
      or coalesce(e ->> 'w', '') !~ '^\d{1,5}$' or coalesce(e ->> 'h', '') !~ '^\d{1,5}$'
      or (e ->> 'w')::int < 1 or (e ->> 'h')::int < 1 then
      raise exception 'Photo invalide.';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'review-photos' and o.name = e ->> 'path') then
      raise exception 'Une photo n''est pas arrivée sur le serveur : renvoyez la version.';
    end if;
    ph := ph || jsonb_build_array(jsonb_build_object('path', e ->> 'path', 'w', (e ->> 'w')::int, 'h', (e ->> 'h')::int,
      'name', left(coalesce(e ->> 'name', ''), 200)));
  end loop;
  if v is null and jsonb_array_length(ph) = 0 then raise exception 'Il manque la vidéo ou les photos.'; end if;
  perform 1 from public.projects where id = p for update;
  n := public.latest_version(p) + 1;
  insert into public.versions (project_id, n, note, video, photos) values (p, n, coalesce(trim(p_note), ''), v, ph);
  update public.projects set approved_version = null, approved_at = null, approved_by_email = null, approved_by_name = null,
    delivery_url = null, delivered_at = null where id = p;
  perform public._notify('version', p, jsonb_build_object('n', n, 'note', coalesce(trim(p_note), ''),
    'photos', jsonb_array_length(ph), 'video', v is not null));
  return n;
end $$;

-- (ancienne forme, vidéo seule)
create or replace function public.add_version(p uuid, p_video text, p_note text) returns int
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(trim(p_video), '') = '' then raise exception 'Il manque la vidéo.'; end if;
  return public.add_version_media(p, p_video, '[]'::jsonb, p_note);
end $$;

-- L'équipe annule un tour (envoyé par erreur, ou pas par le client) : le client le récupère
create or replace function public.cancel_round(p uuid, p_n int) returns void
language plpgsql security definer set search_path = public as $$
declare
  v int;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  update public.rounds set cancelled_at = now(), cancelled_by_email = public.me()
    where project_id = p and n = p_n and cancelled_at is null
    returning version_n into v;
  if v is not null then
    delete from public.comments where project_id = p and version_n = v and role = 'client' and state = 'sent' and round_n = p_n;
  end if;
end $$;

-- L'équipe annule une validation
create or replace function public.cancel_approval(p uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  update public.projects set approved_version = null, approved_at = null, approved_by_email = null, approved_by_name = null,
    delivery_url = null, delivered_at = null where id = p;
end $$;

-- L'équipe livre : le lien des fichiers finaux (WeTransfer, Drive…), envoyé par mail au client
create or replace function public.set_delivery(p uuid, p_url text) returns void
language plpgsql security definer set search_path = public as $$
declare
  u text := trim(coalesce(p_url, ''));
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if u !~* '^https://[^\s<>"]+$' or length(u) > 2000 then
    raise exception 'Collez le lien complet, qui commence par https://';
  end if;
  if not exists (select 1 from public.projects where id = p and approved_version is not null) then
    raise exception 'Le client doit d''abord valider une version.';
  end if;
  update public.projects set delivery_url = u, delivered_at = now() where id = p;
  perform public._notify('delivery', p, jsonb_build_object('url', u));
end $$;

-- Qui peut appeler quoi
revoke execute on function public._check_code(uuid, text) from public, anon, authenticated;
revoke execute on function public._create_project_core(text, text, int, text, jsonb) from public, anon, authenticated;
revoke execute on function public.sign_comment() from public, anon, authenticated;
revoke execute on function public.sign_reply() from public, anon, authenticated;
revoke execute on function public.send_round(uuid, text), public.approve_version(uuid, text, int),
  public.create_project(text, text, int, text, jsonb), public.set_project_code(uuid, text),
  public.add_version(uuid, text, text), public.cancel_round(uuid, int), public.cancel_approval(uuid),
  public.set_delivery(uuid, text)
  from public, anon;
grant execute on function public.send_round(uuid, text), public.approve_version(uuid, text, int),
  public.create_project(text, text, int, text, jsonb), public.set_project_code(uuid, text),
  public.add_version(uuid, text, text), public.cancel_round(uuid, int), public.cancel_approval(uuid),
  public.set_delivery(uuid, text),
  public.is_team(), public.is_member(uuid), public.client_can_comment(uuid), public.rounds_used(uuid), public.latest_version(uuid),
  public.team_status(), public.my_draft_count(uuid)
  to authenticated;
revoke execute on function public._security_conf() from public, anon, authenticated;
revoke execute on function public.team_status(), public.my_draft_count(uuid) from public, anon;

-- --------------------------------------------------------------------------
-- Mails : prévenir le client et l'équipe (envoyés par Resend)
--
-- Qui reçoit quoi :
--   - nouvelle version            → les personnes du client
--   - invitation (ajout d'une personne alors qu'une version est en ligne)
--                                 → cette personne
--   - retours envoyés             → la boîte de l'équipe (team_inbox), + accusé de réception à toutes
--                                   les personnes du client
--   - version validée             → la boîte de l'équipe (team_inbox), + accusé de réception au client
--   - livraison (lien des fichiers finaux) → les personnes du client
-- Les accusés de réception vont à TOUTES les personnes du client : si
-- quelqu'un agit à leur place, elles le voient tout de suite.
--
-- Le code du projet n'est jamais envoyé par mail.
-- Un mail qui échoue ne bloque jamais l'action : l'erreur est notée dans
-- mail_log, et l'équipe la voit dans « Réglages du projet », où elle peut le renvoyer.
--
-- La clé Resend est rangée dans le coffre de Supabase (Vault), jamais ici :
--   select vault.create_secret('re_…', 'resend_api_key');
-- --------------------------------------------------------------------------

create extension if not exists pg_net with schema extensions;

-- Si team_inbox est vide (null) dans _mail_conf, les mails d'équipe partent à chaque membre de la table team,
-- sauf ceux qui ont notify = false : update public.team set notify = false where email = '…';
alter table public.team add column if not exists notify boolean not null default true;

create table if not exists public.mail_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null,
  project_id uuid references public.projects(id) on delete set null,
  recipients text[] not null default '{}',
  subject text not null default '',
  request_id bigint,
  error text
);
create index if not exists mail_log_project on public.mail_log (project_id, at desc);
-- Le mail tel qu'il a été préparé (pour le bouton « Renvoyer »)
alter table public.mail_log add column if not exists payload jsonb;
alter table public.mail_log enable row level security;
revoke all on public.mail_log from anon, authenticated;

-- Réglages des mails (à modifier ici si besoin)
create or replace function public._mail_conf() returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'from', 'BORDZZ <espace@bordzz.fr>',
    'reply_to', 'bordzz.asso@gmail.com',
    -- Boîte qui reçoit les mails d'équipe (retours reçus, validation). null : chaque membre de l'équipe
    'team_inbox', 'bordzz.asso@gmail.com',
    'url', 'https://bordzz.fr/espace/',
    'logo', 'https://bordzz.fr/assets/logo/bordzz-mail.png'
  )
$$;

-- Les comptes de test et les adresses d'exemple ne reçoivent rien
create or replace function public._mail_ok(e text) returns boolean
language sql immutable as $$
  select coalesce(e, '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    and e !~* '^test-[^@]*@bordzz\.fr$'
    and e !~* '@(example|exemple)\.(com|fr|org|net)$'
$$;

create or replace function public._esc(s text) returns text
language sql immutable as $$
  select replace(replace(replace(replace(replace(coalesce(s, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;'), '''', '&#39;')
$$;

create or replace function public._nth(n int) returns text
language sql immutable as $$
  select case when n = 1 then '1er' else n || 'e' end
$$;

create or replace function public._fr_date(ts timestamptz) returns text
language sql stable as $$
  select extract(day from x)::int || case when extract(day from x) = 1 then 'er' else '' end || ' '
    || (array['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'])[extract(month from x)::int]
    || ' à ' || to_char(x, 'HH24"h"MI')
  from (select ts at time zone 'Europe/Paris' as x) t
$$;

create or replace function public._p(h text) returns text
language sql immutable as $$ select '<p style="margin:0 0 14px;">' || h || '</p>' $$;

create or replace function public._alert(h text) returns text
language sql immutable as $$
  select '<p style="margin:4px 0 18px;padding:12px 14px;border-left:3px solid #ff3b1f;background:#cdcdc9;">' || h || '</p>'
$$;

-- Version texte d'un mail (pour les messageries qui n'affichent pas le HTML)
create or replace function public._mail_text(h text) returns text
language sql immutable as $$
  select trim(both E'\n ' from
    replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(
      regexp_replace(regexp_replace(regexp_replace(coalesce(h, ''), '<br\s*/?>', E'\n', 'gi'), '</p>', E'\n\n', 'gi'), '<[^>]+>', '', 'g'),
    '&nbsp;', ' '), '&lt;', '<'), '&gt;', '>'), '&quot;', '"'), '&#39;', ''''), '&rarr;', '→'), '&#9679;', '●'), '&laquo;', '«'), '&raquo;', '»'), '&middot;', '·'), '&amp;', '&'))
$$;

-- La mise en page commune (tableaux et styles en ligne : c'est ce que les messageries savent afficher)
create or replace function public._mail_html(p_pre text, p_kicker text, p_title text, p_body text, p_cta text, p_url text, p_foot text) returns text
language sql immutable as $$
  select '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    || '<meta name="color-scheme" content="light only"><title>BORDZZ</title></head>'
    || '<body style="margin:0;padding:0;background:#0a0a0a;">'
    || '<div style="display:none;max-height:0;overflow:hidden;opacity:0;">' || public._esc(p_pre) || '</div>'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#0a0a0a;"><tr><td align="center" style="padding:32px 12px;">'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#dcdcd8;color:#111111;font-family:Menlo,Consolas,''Courier New'',monospace;">'
    || '<tr><td style="padding:28px 32px 0;"><img src="' || (public._mail_conf() ->> 'logo') || '" width="122" height="24" alt="BORDZZ" style="display:block;border:0;width:122px;height:24px;"></td></tr>'
    || '<tr><td style="padding:30px 32px 0;font-size:11px;line-height:1.4;letter-spacing:1.5px;text-transform:uppercase;"><span style="color:#ff3b1f;">&#9679;</span>&nbsp; ' || p_kicker || '</td></tr>'
    || '<tr><td style="padding:10px 32px 0;font-family:''Arial Narrow'',''Helvetica Neue'',Arial,sans-serif;font-size:30px;line-height:1.05;font-weight:800;text-transform:uppercase;">' || p_title || '</td></tr>'
    || '<tr><td style="padding:22px 32px 0;font-size:14px;line-height:1.6;">' || p_body || '</td></tr>'
    || case when p_cta is null then '' else
         '<tr><td style="padding:8px 32px 0;"><a href="' || public._esc(p_url) || '" style="display:inline-block;background:#111111;color:#dcdcd8;text-decoration:none;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;padding:14px 22px;">' || p_cta || ' &rarr;</a></td></tr>'
       end
    || '<tr><td style="padding:32px 32px 28px;"><div style="border-top:1px solid #b3b3af;padding-top:16px;font-size:11px;line-height:1.6;color:#4a4a48;">' || p_foot || '</div></td></tr>'
    || '</table></td></tr></table></body></html>'
$$;

drop function if exists public._send_mails(text, uuid, jsonb, text, text, text, text, text, text, text);
-- Envoie un mail à chaque destinataire (un seul appel à Resend, en lot).
-- [[prenom]] devient « Camille » ; [[acteur]] devient « Vous avez » pour la personne qui a agi, « Paul a » pour les autres.
create or replace function public._send_mails(p_kind text, p uuid, p_to jsonb, p_subject text, p_kicker text, p_title text,
  p_body text, p_cta text, p_url text, p_foot text, p_actor_email text default null, p_actor_name text default null) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  c jsonb := public._mail_conf();
  html text := public._mail_html(regexp_replace(public._mail_text(p_body), '^Bonjour[^\n]*\s*', ''), p_kicker, p_title, p_body, p_cta, p_url, p_foot);
  txt text := public._mail_text(p_kicker) || E'\n' || public._mail_text(p_title) || E'\n\n' || public._mail_text(p_body)
    || case when p_cta is null then '' else E'\n\n' || public._mail_text(p_cta) || ' : ' || p_url end
    || E'\n\n--\n' || public._mail_text(p_foot);
  batch jsonb := '[]'::jsonb;
  rcpt text[] := '{}';
  r jsonb;
  nm text;
  act text;
  k text;
  rid bigint;
begin
  for r in select * from jsonb_array_elements(coalesce(p_to, '[]'::jsonb)) loop
    if public._mail_ok(r ->> 'email') and not (lower(r ->> 'email') = any (rcpt)) then
      nm := nullif(trim(coalesce(r ->> 'name', '')), '');
      act := case when lower(r ->> 'email') = lower(coalesce(p_actor_email, '')) then 'Vous avez'
                  else coalesce(nullif(trim(p_actor_name), ''), 'Quelqu''un') || ' a' end;
      batch := batch || jsonb_build_array(jsonb_build_object(
        'from', c ->> 'from',
        'reply_to', c ->> 'reply_to',
        'to', jsonb_build_array(lower(r ->> 'email')),
        'subject', p_subject,
        'html', replace(replace(html, '[[prenom]]', coalesce(' ' || public._esc(nm), '')), '[[acteur]]', public._esc(act)),
        'text', replace(replace(txt, '[[prenom]]', coalesce(' ' || nm, '')), '[[acteur]]', act)
      ));
      rcpt := rcpt || lower(r ->> 'email');
    end if;
  end loop;
  if jsonb_array_length(batch) = 0 then return; end if;
  select decrypted_secret into k from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if k is null then
    insert into public.mail_log (kind, project_id, recipients, subject, error, payload)
      values (p_kind, p, rcpt, p_subject, 'Pas envoyé : la clé Resend n''est pas dans le coffre (resend_api_key).', batch);
    return;
  end if;
  rid := net.http_post(
    url := 'https://api.resend.com/emails/batch',
    body := batch,
    headers := jsonb_build_object('Authorization', 'Bearer ' || k, 'Content-Type', 'application/json'),
    timeout_milliseconds := 10000
  );
  insert into public.mail_log (kind, project_id, recipients, subject, request_id, payload) values (p_kind, p, rcpt, p_subject, rid, batch);
end $$;

-- Écrit et envoie les mails d'un événement. Ne fait jamais échouer l'action qui l'appelle.
create or replace function public._notify(p_kind text, p uuid, d jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  c jsonb := public._mail_conf();
  pr public.projects%rowtype;
  link text;
  t text;
  members jsonb;
  crew jsonb;
  used int;
  remaining int;
  who text := public._esc(public.my_name(p));
  who_mail text := public._esc(public.me());
  howto text := public._p('Pour vous connecter, entrez simplement votre adresse email sur la page de l''espace&nbsp;: vous recevez un lien et un code. '
    || 'Pour envoyer vos retours ou valider une version, on vous demande le code du projet que l''équipe vous a transmis.');
  foot_client text := 'BORDZZ &middot; bordzz.fr<br>Vous recevez ce mail parce que vous êtes invité sur un projet de l''espace client BORDZZ. Une question&nbsp;? Répondez simplement à ce mail.';
  foot_team text := 'BORDZZ &middot; espace client<br>Notification envoyée à la boîte de l''équipe.';
  alert text := public._alert('<b>Ce n''était ni vous ni quelqu''un de votre équipe&nbsp;?</b> Répondez tout de suite à ce mail&nbsp;: on annule l''action et on change le code du projet.');
  n int;
  v int;
  k int;
  note text;
begin
  select * into pr from public.projects where id = p;
  if not found then return; end if;
  link := (c ->> 'url') || '?p=' || p;
  t := '&laquo;&nbsp;' || public._esc(pr.title) || '&nbsp;&raquo;';
  used := public.rounds_used(p);
  remaining := greatest(pr.rounds_allowed - used, 0);
  select coalesce(jsonb_agg(jsonb_build_object('email', m.email, 'name', m.name)), '[]'::jsonb) into members
    from public.project_members m where m.project_id = p;
  select coalesce(jsonb_agg(jsonb_build_object('email', tm.email, 'name', tm.name)), '[]'::jsonb) into crew
    from public.team tm where tm.notify;
  if nullif(c ->> 'team_inbox', '') is not null then
    crew := jsonb_build_array(jsonb_build_object('email', c ->> 'team_inbox', 'name', 'BORDZZ'));
  end if;

  if p_kind = 'version' then
    n := (d ->> 'n')::int;
    note := nullif(trim(coalesce(d ->> 'note', '')), '');
    perform public._send_mails('version', p, members,
      'La V' || n || ' de « ' || pr.title || ' » est en ligne',
      'V' || n || ' en ligne', t,
      public._p('Bonjour[[prenom]],')
        || public._p(case when n = 1 and coalesce((d ->> 'video')::boolean, true) then 'Le premier montage de ' || t || ' est en ligne.'
                          when n = 1 then 'La première sélection de photos de ' || t || ' est en ligne.'
                          else 'La V' || n || ' de ' || t || ' est en ligne.' end
             || case when coalesce((d ->> 'photos')::int, 0) > 0 then ' Elle contient ' || (d ->> 'photos') || ' photo'
                  || case when (d ->> 'photos')::int > 1 then 's' else '' end
                  || case when coalesce((d ->> 'video')::boolean, false) then ' en plus de la vidéo' else '' end || '.' else '' end)
        || case when n > 1 and note is not null then public._p('<b>Ce qui change&nbsp;:</b> ' || public._esc(note)) else '' end
        || public._p(case when remaining > 0 then
             case when coalesce((d ->> 'video')::boolean, true) then 'Regardez-la, cliquez sur l''image pour commenter au moment exact'
                  else 'Ouvrez chaque photo et commentez-la directement sur l''image' end
             || ', puis envoyez tous vos retours d''un coup. '
             || 'Il vous reste <b>' || remaining || ' tour' || case when remaining > 1 then 's' else '' end || ' de retours</b> sur ' || pr.rounds_allowed || '.'
           else 'Les tours de retours prévus sont utilisés&nbsp;: il vous reste à valider cette version.' end)
        || case when n = 1 then howto else '' end,
      'Voir la V' || n, link, foot_client);

  elsif p_kind = 'invite' then
    perform public._send_mails('invite', p, jsonb_build_array(jsonb_build_object('email', d ->> 'email', 'name', d ->> 'name')),
      'Votre espace BORDZZ pour « ' || pr.title || ' »',
      'Invitation', t,
      public._p('Bonjour[[prenom]],')
        || public._p('L''équipe BORDZZ vous a ouvert l''espace de ' || t || '&nbsp;: vous y regardez chaque version du montage et vous commentez directement sur l''image. '
           || 'La V' || public.latest_version(p) || ' vous attend.')
        || howto,
      'Ouvrir l''espace', link, foot_client);

  elsif p_kind = 'round' then
    n := (d ->> 'n')::int;
    v := (d ->> 'v')::int;
    k := (d ->> 'count')::int;
    perform public._send_mails('round', p, crew,
      'Retours reçus · « ' || pr.title || ' » V' || v || ' (' || public._nth(n) || ' tour)',
      public._nth(n) || ' tour sur ' || pr.rounds_allowed, t,
      public._p(who || ' (' || who_mail || ') a envoyé <b>' || k || ' commentaire' || case when k > 1 then 's' else '' end || '</b> sur la V' || v
           || ' de ' || t || ' (' || public._esc(pr.client_name) || ').')
        || public._p(case when remaining > 0 then 'Il lui reste ' || remaining || ' tour' || case when remaining > 1 then 's' else '' end || ' de retours.'
                          else 'C''était le dernier tour prévu au contrat&nbsp;: la prochaine version sera à valider.' end)
        || public._p('Traitez-les, répondez si besoin, puis mettez la V' || (v + 1) || ' en ligne.'),
      'Voir les retours', link, foot_team);
    perform public._send_mails('round_receipt', p, members,
      'Vos retours sur « ' || pr.title || ' » sont bien partis',
      'Accusé de réception', t,
      public._p('Bonjour[[prenom]],')
        || public._p('[[acteur]] envoyé les retours du ' || public._nth(n) || ' tour sur la V' || v || ' de ' || t
           || ' (' || k || ' commentaire' || case when k > 1 then 's' else '' end || '), le ' || public._fr_date(now()) || '. '
           || 'L''équipe prépare la V' || (v + 1) || ' et vous prévient dès qu''elle est en ligne.')
        || alert,
      'Voir les retours envoyés', link, foot_client, public.me(), public.my_name(p));

  elsif p_kind = 'approve' then
    v := (d ->> 'v')::int;
    perform public._send_mails('approve', p, crew,
      '« ' || pr.title || ' » : V' || v || ' validée',
      'Validation', t,
      public._p(who || ' (' || who_mail || ') a validé la V' || v || ' de ' || t || ' (' || public._esc(pr.client_name) || '), le ' || public._fr_date(now()) || '.')
        || public._p('Il reste à livrer&nbsp;: collez le lien des fichiers finaux dans le projet, le client le reçoit par mail.'),
      'Ouvrir le projet', link, foot_team);
    perform public._send_mails('approve_receipt', p, members,
      'Validation de « ' || pr.title || ' » enregistrée',
      'Accusé de réception', t,
      public._p('Bonjour[[prenom]],')
        || public._p('[[acteur]] validé la V' || v || ' de ' || t || ', le ' || public._fr_date(now()) || '. Merci&nbsp;! L''équipe prépare vos fichiers finaux&nbsp;: vous recevrez un mail avec le lien de téléchargement.')
        || alert,
      'Ouvrir l''espace', link, foot_client, public.me(), public.my_name(p));

  elsif p_kind = 'delivery' then
    perform public._send_mails('delivery', p, members,
      'Vos fichiers finaux de « ' || pr.title || ' » sont prêts',
      'Livraison', t,
      public._p('Bonjour[[prenom]],')
        || public._p('Les fichiers finaux de ' || t || ' (V' || pr.approved_version || ' validée) sont prêts. '
           || 'Téléchargez-les avec le bouton ci-dessous et enregistrez-les chez vous&nbsp;: selon le service utilisé, le lien peut expirer au bout de quelques jours.')
        || public._p('Le lien reste aussi disponible dans votre espace BORDZZ. Merci pour votre confiance&nbsp;!'),
      'Télécharger les fichiers', d ->> 'url', foot_client);
  end if;
exception when others then
  begin
    insert into public.mail_log (kind, project_id, subject, error) values (p_kind, p, '', 'Erreur : ' || sqlerrm);
  exception when others then null;
  end;
end $$;

-- Une personne invitée sur un projet qui a déjà une version reçoit son invitation
-- (sinon, le mail de la V1 lui sert d'invitation)
create or replace function public.member_invited() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.latest_version(new.project_id) > 0 then
    perform public._notify('invite', new.project_id, jsonb_build_object('email', new.email, 'name', new.name));
  end if;
  return null;
end $$;
drop trigger if exists member_invited on public.project_members;
create trigger member_invited after insert on public.project_members for each row execute function public.member_invited();

-- L'équipe consulte les derniers mails d'un projet et s'ils sont bien partis
drop function if exists public.mail_log_recent(uuid);
create or replace function public.mail_log_recent(p uuid default null)
returns table (id bigint, sent_at timestamptz, kind text, recipients text[], subject text, status text, can_resend boolean)
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if not public.is_team() then return; end if;
  return query
    select l.id, l.at, l.kind, l.recipients, l.subject,
      case
        when l.error is not null then l.error
        when r.id is null and l.at > now() - interval '2 minutes' then 'en cours'
        when r.id is null then 'parti'
        when r.status_code between 200 and 299 then 'envoyé'
        when r.status_code is not null then 'refusé par Resend (' || r.status_code || ') ' || left(coalesce(r.content, ''), 300)
        else 'échec : ' || coalesce(r.error_msg, 'inconnu')
      end,
      l.payload is not null
    from public.mail_log l
    left join net._http_response r on r.id = l.request_id
    where p is null or l.project_id = p or l.quote_id = p
    order by l.at desc
    limit 40;
end $$;

-- L'équipe renvoie un mail (raté, ou que le client n'a pas retrouvé)
create or replace function public.resend_mail(p_id bigint) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  l public.mail_log%rowtype;
  k text;
  rid bigint;
  nid bigint;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select * into l from public.mail_log where mail_log.id = p_id;
  if not found or l.payload is null then raise exception 'Ce mail ne peut pas être renvoyé.'; end if;
  select decrypted_secret into k from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if k is null then raise exception 'La clé Resend n''est pas dans le coffre (resend_api_key).'; end if;
  rid := net.http_post(
    url := 'https://api.resend.com/emails/batch',
    body := l.payload,
    headers := jsonb_build_object('Authorization', 'Bearer ' || k, 'Content-Type', 'application/json'),
    timeout_milliseconds := 10000
  );
  insert into public.mail_log (kind, project_id, quote_id, recipients, subject, request_id, payload)
    values (l.kind, l.project_id, l.quote_id, l.recipients, l.subject, rid, l.payload)
    returning mail_log.id into nid;
  return jsonb_build_object('ok', true, 'id', nid);
end $$;

revoke execute on function public._mail_conf(), public._mail_ok(text), public._esc(text), public._nth(int), public._fr_date(timestamptz),
  public._p(text), public._alert(text), public._mail_text(text), public._mail_html(text, text, text, text, text, text, text),
  public._send_mails(text, uuid, jsonb, text, text, text, text, text, text, text, text, text), public._notify(text, uuid, jsonb),
  public.member_invited()
  from public, anon, authenticated;
revoke execute on function public.mail_log_recent(uuid), public.resend_mail(bigint) from public, anon;
grant execute on function public.mail_log_recent(uuid), public.resend_mail(bigint) to authenticated;

-- --------------------------------------------------------------------------
-- Comptes : seules l'équipe et les personnes invitées sur un projet peuvent
-- en créer un (sinon n'importe qui pourrait faire partir des mails de
-- connexion depuis bordzz.fr). À brancher une fois dans Supabase :
-- Authentication → Hooks → Before User Created → Postgres → hook_before_user_created
-- --------------------------------------------------------------------------
create or replace function public.hook_before_user_created(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  e text := lower(coalesce(event -> 'user' ->> 'email', ''));
begin
  if e <> '' and (exists (select 1 from public.team where email = e)
               or exists (select 1 from public.project_members where email = e)) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object('http_code', 403,
    'message', 'Cette adresse n''est invitée sur aucun projet BORDZZ. Utilisez l''email auquel l''équipe vous a invité.'));
end $$;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
revoke execute on function public.hook_before_user_created(jsonb) from public, anon, authenticated;

-- --------------------------------------------------------------------------
-- Bunny : envoyer un montage depuis l'espace (glisser le fichier, sans copier
-- d'identifiant). La base crée la vidéo chez Bunny et signe l'envoi ; le
-- fichier part ensuite directement du navigateur vers Bunny.
-- La clé API de la bibliothèque est rangée dans le coffre (Vault) sous le nom
-- bunny_api_key (Bunny → Stream → la bibliothèque → API → API Key).
-- --------------------------------------------------------------------------
do $$
begin
  create extension if not exists http with schema extensions;
exception when others then
  raise notice 'Extension http indisponible (%) : l''envoi direct vers Bunny ne marchera pas, le collage d''identifiant si.', sqlerrm;
end $$;

-- Réglages Bunny (à modifier ici si la bibliothèque change)
create or replace function public._bunny_conf() returns jsonb
language sql immutable as $$
  select jsonb_build_object('library', '824782')
$$;

-- Appelle l'API Bunny avec la clé du coffre ; renvoie la réponse (JSON)
create or replace function public._bunny_call(p_method text, p_path text, p_body text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  k text;
  r record;
begin
  select decrypted_secret into k from vault.decrypted_secrets where name = 'bunny_api_key' limit 1;
  if k is null then raise exception 'La clé API Bunny n''est pas dans le coffre (bunny_api_key).'; end if;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '20');
  select * into r from extensions.http((
    p_method,
    'https://video.bunnycdn.com/library/' || (public._bunny_conf() ->> 'library') || p_path,
    array[extensions.http_header('AccessKey', k), extensions.http_header('Accept', 'application/json')],
    case when p_body is null then null else 'application/json' end,
    p_body
  )::extensions.http_request);
  if r.status is null or r.status not between 200 and 299 then
    raise exception 'Bunny a refusé la demande (%) : %', r.status, left(coalesce(r.content, ''), 200);
  end if;
  if coalesce(trim(r.content), '') = '' then return '{}'::jsonb; end if;
  return r.content::jsonb;
end $$;

-- L'équipe prépare l'envoi d'un montage : la vidéo est créée chez Bunny, et l'envoi signé (valable 12 h)
create or replace function public.bunny_upload_start(p uuid, p_title text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  lib text := public._bunny_conf() ->> 'library';
  v jsonb;
  g text;
  k text;
  ex bigint;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if not exists (select 1 from public.projects where id = p) then raise exception 'Projet introuvable.'; end if;
  v := public._bunny_call('POST', '/videos', jsonb_build_object('title', left(coalesce(nullif(trim(p_title), ''), 'Montage'), 200))::text);
  g := v ->> 'guid';
  if g is null then raise exception 'Bunny n''a pas créé la vidéo.'; end if;
  select decrypted_secret into k from vault.decrypted_secrets where name = 'bunny_api_key' limit 1;
  ex := extract(epoch from now() + interval '12 hours')::bigint;
  return jsonb_build_object(
    'library', lib,
    'guid', g,
    'expire', ex,
    'signature', encode(extensions.digest(lib || k || ex::text || g, 'sha256'), 'hex')
  );
end $$;

-- Où en est Bunny avec cette vidéo ? (4 = prête ; 5 et 6 = échec)
create or replace function public.bunny_video_status(p_guid text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v jsonb;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if coalesce(p_guid, '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Identifiant de vidéo invalide.'; end if;
  v := public._bunny_call('GET', '/videos/' || lower(p_guid));
  return jsonb_build_object(
    'status', (v ->> 'status')::int,
    'progress', coalesce((v ->> 'encodeProgress')::int, 0),
    'length', coalesce((v ->> 'length')::int, 0),
    'resolutions', coalesce(v ->> 'availableResolutions', '')
  );
end $$;

-- L'équipe abandonne un envoi : la vidéo commencée est supprimée de Bunny (sauf si une version l'utilise)
create or replace function public.bunny_upload_cancel(p_guid text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if coalesce(p_guid, '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Identifiant de vidéo invalide.'; end if;
  if exists (select 1 from public.versions where lower(video) = lower(p_guid)) then return; end if;
  perform public._bunny_call('DELETE', '/videos/' || lower(p_guid));
end $$;

revoke execute on function public._bunny_conf(), public._bunny_call(text, text, text) from public, anon, authenticated;
revoke execute on function public.bunny_upload_start(uuid, text), public.bunny_video_status(text), public.bunny_upload_cancel(text) from public, anon;
grant execute on function public.bunny_upload_start(uuid, text), public.bunny_video_status(text), public.bunny_upload_cancel(text) to authenticated;

-- ==========================================================================
-- DEVIS ET FACTURES
--
-- L'équipe prépare les devis dans l'espace (écran « Devis »). Le client reçoit
-- un lien secret (bordzz.fr/devis/?t=…) : il y lit son devis, coche les
-- options qui l'intéressent, le télécharge en PDF et donne son « Bon pour
-- accord » en ligne (nom, date, heure et adresse IP sont gardés comme preuve).
-- À l'acceptation, l'espace client du projet est créé tout seul.
-- Un devis accepté donne une facture d'acompte puis une facture de solde (ou
-- une facture unique). Les factures ont une numérotation sans trou et ne se
-- modifient plus : une erreur s'annule par un avoir (obligation légale).
-- Tout est réservé à l'équipe (avec la double authentification), sauf ce que
-- le lien secret montre au client : jamais les coûts, la marge ou les notes internes.
-- ==========================================================================

-- Les informations de l'association (mentions obligatoires) et les réglages par défaut
create table if not exists public.org_settings (
  id int primary key default 1 check (id = 1),
  name text not null default 'BORDZZ.' check (length(name) between 1 and 120),
  legal_form text not null default 'Association loi 1901' check (length(legal_form) <= 120),
  address text not null default '41 rue Lagrange, 33000 Bordeaux' check (length(address) <= 300),
  siret text not null default '132 835 489 00015' check (length(siret) <= 40),
  rna text not null default 'W332037969' check (length(rna) <= 40),
  ape text not null default '59.11B' check (length(ape) <= 20),
  email text not null default 'bordzz.asso@gmail.com' check (length(email) <= 200),
  phone text not null default '' check (length(phone) <= 40),
  website text not null default 'bordzz.fr' check (length(website) <= 200),
  vat_mode text not null default 'franchise' check (vat_mode in ('franchise', 'assujetti')),
  vat_rate numeric(5, 2) not null default 20 check (vat_rate between 0 and 100),
  vat_number text not null default '' check (length(vat_number) <= 40),
  vat_mention text not null default 'TVA non applicable, art. 293 B du CGI' check (length(vat_mention) <= 200),
  iban text not null default '' check (length(iban) <= 60),
  bic text not null default '' check (length(bic) <= 20),
  deposit_pct numeric(5, 2) not null default 30 check (deposit_pct between 0 and 100),
  validity_days int not null default 30 check (validity_days between 1 and 365),
  payment_days int not null default 30 check (payment_days between 0 and 60),
  terms text not null default '' check (length(terms) <= 6000),
  updated_at timestamptz not null default now()
);
-- Préfixe des numéros de devis (D-2026-001, DEV-2026-001…)
alter table public.org_settings add column if not exists quote_prefix text not null default 'D' check (quote_prefix ~ '^[A-Z]{1,6}$');
insert into public.org_settings (id, terms) values (1,
  'La commande est ferme à la signature du « Bon pour accord » et au versement de l''acompte indiqué. '
  || 'Le solde est dû à la livraison des fichiers finaux, au plus tard à l''échéance de la facture. '
  || 'Le nombre de tours de retours compris est indiqué sur le devis ; un tour supplémentaire fait l''objet d''un nouveau devis. '
  || 'Les fichiers sont livrés en ligne ; le client en conserve lui-même une copie. '
  || 'Le client peut utiliser les vidéos livrées pour sa propre communication, sans limite de durée. '
  || 'Sauf refus écrit du client, BORDZZ. peut présenter les images dans son portfolio et sur ses réseaux.')
on conflict (id) do nothing;

-- Numérotation : D-2026-001 (devis), F-2026-001 (factures), AV-2026-001 (avoirs). Sans trou, par année.
create table if not exists public.doc_counters (
  kind text not null,
  year int not null,
  last int not null default 0,
  primary key (kind, year)
);

-- Le carnet d'adresses des clients
create table if not exists public.clients (
  id uuid primary key default gen_random_uuid(),
  org text not null default '' check (length(org) <= 200),
  name text not null default '' check (length(name) <= 200),
  email text not null default '' check (email = '' or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone text not null default '' check (length(phone) <= 40),
  address text not null default '' check (length(address) <= 500),
  siren text not null default '' check (length(siren) <= 20),
  is_pro boolean not null default true,
  notes text not null default '' check (length(notes) <= 4000),
  created_at timestamptz not null default now(),
  check (length(org) + length(name) > 0)
);

-- Le catalogue : des lignes types. Prix de vente et coût réel facultatifs (chaque devis fixe les siens).
create table if not exists public.catalog_items (
  id uuid primary key default gen_random_uuid(),
  label text not null check (length(label) between 1 and 300),
  description text not null default '' check (length(description) <= 2000),
  unit text not null default 'forfait' check (unit in ('forfait', 'jour', 'demi-journée', 'heure', 'km', 'pièce', 'vidéo')),
  unit_price numeric(10, 2) check (unit_price is null or unit_price between -1000000 and 1000000),
  unit_cost numeric(10, 2) check (unit_cost is null or unit_cost between 0 and 1000000),
  optional boolean not null default false,
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
insert into public.catalog_items (label, description, unit, optional, sort)
select * from (values
  ('Tournage', 'Opérateur caméra, matériel compris', 'jour', false, 10),
  ('Tournage (demi-journée)', 'Opérateur caméra, matériel compris', 'demi-journée', false, 20),
  ('Montage aftermovie', 'Film de 1 à 3 minutes, étalonnage et mixage son compris', 'forfait', false, 30),
  ('Montage clip', 'Montage, étalonnage et effets', 'forfait', false, 40),
  ('Teaser', 'Moins de 30 secondes, pour annoncer le film', 'vidéo', true, 50),
  ('Version verticale', 'Format 9:16 pour Reels, TikTok, Shorts', 'vidéo', true, 60),
  ('Captation complète du live', 'Concert ou spectacle filmé en entier', 'forfait', true, 70),
  ('Photos', 'Sélection retouchée', 'forfait', true, 80),
  ('Prises de vue au drone', 'Selon les autorisations de vol', 'jour', true, 90),
  ('Frais de déplacement', 'Aller-retour depuis Bordeaux', 'km', false, 100)
) as v(label, description, unit, optional, sort)
where not exists (select 1 from public.catalog_items);
-- L'unité est libre (jour, nuit, kit / jour, personne…)
alter table public.catalog_items drop constraint if exists catalog_items_unit_check;
alter table public.catalog_items drop constraint if exists catalog_items_unit_len;
alter table public.catalog_items add constraint catalog_items_unit_len check (length(unit) between 1 and 30);
-- Rubrique (Tournage, Post-production…) et temps de travail estimé par unité (interne, jamais montré au client)
alter table public.catalog_items add column if not exists category text not null default '' check (length(category) <= 60);
alter table public.catalog_items add column if not exists hours numeric(7, 2) check (hours is null or hours between 0 and 10000);

-- Les devis
create table if not exists public.quotes (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  status text not null default 'draft'
    check (status in ('draft', 'sent', 'viewed', 'accepted', 'refused', 'expired', 'invoiced', 'paid', 'cancelled')),
  client_id uuid references public.clients(id) on delete set null,
  client jsonb not null default '{}'::jsonb check (jsonb_typeof(client) = 'object'),
  title text not null default '' check (length(title) <= 200),
  event_date date,
  event_place text not null default '' check (length(event_place) <= 200),
  intro text not null default '' check (length(intro) <= 4000),
  lines jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array'),
  discount_pct numeric(5, 2) not null default 0 check (discount_pct between 0 and 100),
  discount_label text not null default '' check (length(discount_label) <= 120),
  deposit_pct numeric(5, 2) not null default 30 check (deposit_pct between 0 and 100),
  vat_mode text not null default 'franchise' check (vat_mode in ('franchise', 'assujetti')),
  vat_rate numeric(5, 2) not null default 20 check (vat_rate between 0 and 100),
  rounds_allowed int not null default 2 check (rounds_allowed between 0 and 20),
  auto_project boolean not null default true,
  valid_until date not null,
  notes text not null default '' check (length(notes) <= 4000),
  internal_notes text not null default '' check (length(internal_notes) <= 4000),
  totals jsonb not null default '{}'::jsonb,
  revision int not null default 0,
  public_token text not null unique,
  sent_at timestamptz,
  reminded_at timestamptz,
  first_viewed_at timestamptz,
  last_viewed_at timestamptz,
  view_count int not null default 0,
  accepted_at timestamptz,
  accepted_name text,
  accepted_via text,
  accepted_meta jsonb,
  accepted_snapshot jsonb,
  org_snapshot jsonb,
  refused_at timestamptz,
  refused_reason text,
  project_id uuid references public.projects(id) on delete set null,
  project_code text,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists quotes_status on public.quotes (status, created_at desc);
-- L'estimation interne : coût d'une heure de travail et taux de vente au moment du devis (jamais montrés au client)
alter table public.quotes add column if not exists cost_rate numeric(10, 2) check (cost_rate is null or cost_rate between 0 and 10000);
alter table public.quotes add column if not exists sell_rate numeric(10, 2) check (sell_rate is null or sell_rate between 0 and 10000);
-- Les échanges : demandes de modification du client, relances de l'équipe
alter table public.quotes add column if not exists messages jsonb not null default '[]'::jsonb check (jsonb_typeof(messages) = 'array');
-- En haut du devis : la fin de l'événement, la formule (« 2 personnes sur site, 2 jours »), les livrables (un par ligne)
alter table public.quotes add column if not exists event_end date;
alter table public.quotes add column if not exists event_note text not null default '' check (length(event_note) <= 300);
alter table public.quotes add column if not exists deliverables text not null default '' check (length(deliverables) <= 2000);
-- En bas : le texte de l'encadré « Ce que nous offrons » (facultatif)
alter table public.quotes add column if not exists gift_note text not null default '' check (length(gift_note) <= 600);

-- Les factures (et les avoirs, qui annulent une facture)
create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  quote_id uuid not null references public.quotes(id) on delete restrict,
  kind text not null check (kind in ('acompte', 'solde', 'totale', 'avoir')),
  refers_to uuid references public.invoices(id) on delete restrict,
  net numeric(12, 2) not null,
  vat numeric(12, 2) not null default 0,
  total numeric(12, 2) not null,
  issued_at timestamptz not null default now(),
  due date,
  paid_at timestamptz,
  pay_method text not null default '',
  cancelled_at timestamptz,
  reminded_at timestamptz,
  snapshot jsonb not null,
  created_by text not null default ''
);
create index if not exists invoices_quote on public.invoices (quote_id, issued_at);

-- Les tarifs (outil interne de l'équipe) : ce que coûte une heure de travail à l'association, et le taux de vente.
-- Le calcul se fait dans l'écran « Tarifs » de l'espace ; la base garde les réponses (model) et les taux obtenus.
create table if not exists public.pricing (
  id int primary key default 1 check (id = 1),
  model jsonb not null default '{}'::jsonb check (jsonb_typeof(model) = 'object' and pg_column_size(model) < 100000),
  cost_hour numeric(10, 2) check (cost_hour is null or cost_hour between 0 and 10000),
  sell_hour numeric(10, 2) check (sell_hour is null or sell_hour between 0 and 10000),
  hours_day numeric(4, 1) not null default 7 check (hours_day between 1 and 24),
  frais_markup numeric(5, 2) not null default 0 check (frais_markup between 0 and 500),
  round_to int not null default 5 check (round_to in (1, 5, 10, 50)),
  updated_at timestamptz not null default now()
);

-- Les modèles de devis (aftermovie, clip…) : des lignes avec un temps estimé ; les prix viennent des tarifs
create table if not exists public.quote_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 120),
  description text not null default '' check (length(description) <= 500),
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 200000),
  sort int not null default 0,
  created_at timestamptz not null default now()
);

alter table public.pricing enable row level security;
alter table public.quote_templates enable row level security;
revoke all on public.pricing, public.quote_templates from anon, authenticated;
grant select on public.pricing to authenticated;
grant update (model, cost_hour, sell_hour, hours_day, frais_markup, round_to, updated_at) on public.pricing to authenticated;
drop policy if exists pricing_team_read on public.pricing;
create policy pricing_team_read on public.pricing for select to authenticated using (public.is_team());
drop policy if exists pricing_team_update on public.pricing;
create policy pricing_team_update on public.pricing for update to authenticated using (public.is_team()) with check (public.is_team());
grant select, insert, update, delete on public.quote_templates to authenticated;
drop policy if exists templates_team on public.quote_templates;
create policy templates_team on public.quote_templates for all to authenticated using (public.is_team()) with check (public.is_team());

-- Le matériel à louer (tarif par jour) : pour composer un pack « caméra & optiques » dans un devis
create table if not exists public.rental_items (
  id uuid primary key default gen_random_uuid(),
  label text not null check (length(label) between 1 and 200),
  category text not null default '' check (length(category) <= 60),
  day_rate numeric(10, 2) not null default 0 check (day_rate between 0 and 100000),
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
alter table public.rental_items enable row level security;
revoke all on public.rental_items from anon, authenticated;
grant select, insert, update, delete on public.rental_items to authenticated;
drop policy if exists rental_team on public.rental_items;
create policy rental_team on public.rental_items for all to authenticated using (public.is_team()) with check (public.is_team());

-- Ce qui ne doit être fait qu'une fois (ajouter des exemples…), même si on relance ce fichier
create table if not exists public.schema_flags (name text primary key, at timestamptz not null default now());
alter table public.schema_flags enable row level security;
revoke all on public.schema_flags from anon, authenticated;

do $$
begin
  if exists (select 1 from public.schema_flags where name = 'rental_seed') then return; end if;
  insert into public.rental_items (label, category, day_rate, sort)
  select * from (values
    ('Sony A7S III (boîtier, batteries, cartes)', 'Caméras', 75::numeric, 10),
    ('Canon C50', 'Caméras', 80, 20),
    ('Sony A7 IV', 'Caméras', 40, 30),
    ('Sony FE 24-70 mm f/2.8 GM II', 'Optiques', 45, 40),
    ('Canon 24-105 mm f/2.8', 'Optiques', 60, 50),
    ('Tamron 70-180 mm f/2.8', 'Optiques', 30, 60),
    ('Tamron 28-70 mm', 'Optiques', 20, 70),
    ('Laowa 10 mm f/2.8', 'Optiques', 20, 80),
    ('Moniteurs', 'Accessoires', 20, 90),
    ('Batteries', 'Accessoires', 10, 100),
    ('Lumière', 'Lumière et son', 5, 110),
    ('Son', 'Lumière et son', 10, 120)
  ) as v(label, category, day_rate, sort)
  where not exists (select 1 from public.rental_items r where r.label = v.label);
  insert into public.catalog_items (label, description, unit, optional, sort, category, hours)
  select * from (values
    ('Hébergement de l''équipe', 'Nuits sur place pour l''équipe', 'nuit', false, 108, 'Frais', null::numeric),
    ('Préproduction et coordination', 'Repérages, plan de tournage, liste des moments clés avec l''organisation, coordination de l''équipe sur site', 'forfait', false, 3, 'Préparation', 6)
  ) as v(label, description, unit, optional, sort, category, hours)
  where not exists (select 1 from public.catalog_items c where c.label = v.label);
  insert into public.schema_flags (name) values ('rental_seed');
end $$;

-- Une seule fois : les tarifs vides, le catalogue enrichi (rubriques, temps), et cinq modèles de départ.
-- Les temps sont des points de départ, à ajuster à votre façon de travailler.
do $$
begin
  if exists (select 1 from public.pricing) then return; end if;
  insert into public.pricing (id) values (1);

  update public.catalog_items c set category = v.category, hours = coalesce(c.hours, v.hours)
  from (values
    ('Tournage', 'Tournage', 10::numeric), ('Tournage (demi-journée)', 'Tournage', 5), ('Captation complète du live', 'Tournage', 8),
    ('Prises de vue au drone', 'Tournage', 3), ('Photos', 'Tournage', 6),
    ('Montage aftermovie', 'Post-production', 16), ('Montage clip', 'Post-production', 20),
    ('Teaser', 'Post-production', 4), ('Version verticale', 'Post-production', 3),
    ('Frais de déplacement', 'Frais', null)
  ) as v(label, category, hours)
  where c.label = v.label and c.category = '';

  insert into public.catalog_items (label, description, unit, optional, sort, category, hours)
  select * from (values
    ('Préparation et repérages', 'Échange sur vos attentes, repérage des lieux, planning', 'forfait', false, 2, 'Préparation', 4::numeric),
    ('Écriture et découpage', 'Idées, découpage technique, liste des plans', 'forfait', false, 4, 'Préparation', 6),
    ('Dérushage et sélection', 'Tri des images et du son', 'forfait', false, 32, 'Post-production', 4),
    ('Étalonnage', 'Couleurs et ambiance de l''image', 'forfait', false, 44, 'Post-production', 3),
    ('Mixage son', 'Voix, musique, ambiances', 'forfait', false, 46, 'Post-production', 2),
    ('Habillage graphique', 'Titres, logos, textes à l''écran', 'forfait', false, 48, 'Post-production', 4),
    ('Sous-titres', 'Incrustés, pour une lecture sans le son', 'vidéo', true, 62, 'Post-production', 1),
    ('Export et livraison', 'Fichiers HD et formats réseaux, livrés en ligne', 'forfait', false, 66, 'Post-production', 1),
    ('Licence musicale', 'Musique libre de droits pour la diffusion', 'pièce', false, 102, 'Frais', null),
    ('Location de matériel', 'Selon les besoins du tournage', 'jour', false, 104, 'Frais', null),
    ('Repas et hébergement', 'Pour les tournages loin de Bordeaux', 'forfait', false, 106, 'Frais', null)
  ) as v(label, description, unit, optional, sort, category, hours)
  where not exists (select 1 from public.catalog_items c where c.label = v.label);

  insert into public.quote_templates (name, description, sort, data) values
  ('Aftermovie de festival', 'Une journée de tournage, un film de 1 à 3 minutes. Teaser, vertical, photos et drone en options.', 10, $t${
    "title": "Aftermovie",
    "intro": "Bonjour,\nVoici notre proposition pour l'aftermovie de votre événement : une journée sur place, puis un film de 1 à 3 minutes qui donne envie d'y être.",
    "notes": "Livraison du film sous 3 semaines après l'événement.",
    "rounds_allowed": 2,
    "lines": [
      {"kind": "section", "label": "Préparation"},
      {"label": "Préparation et repérages", "description": "Échange sur vos attentes, repérage des lieux, planning de tournage", "qty": 1, "unit": "forfait", "hours": 4},
      {"kind": "section", "label": "Tournage"},
      {"label": "Tournage", "description": "Un opérateur caméra sur place, matériel compris", "qty": 1, "unit": "jour", "hours": 10},
      {"kind": "section", "label": "Post-production"},
      {"label": "Dérushage et sélection", "qty": 1, "unit": "forfait", "hours": 4},
      {"label": "Montage de l'aftermovie", "description": "Film de 1 à 3 minutes, tours de retours compris", "qty": 1, "unit": "forfait", "hours": 16},
      {"label": "Étalonnage et mixage son", "qty": 1, "unit": "forfait", "hours": 4},
      {"label": "Export et livraison", "description": "Fichiers HD et formats réseaux, livrés en ligne", "qty": 1, "unit": "forfait", "hours": 1},
      {"kind": "section", "label": "Options"},
      {"label": "Teaser", "description": "20 à 30 secondes pour annoncer le film", "qty": 1, "unit": "vidéo", "hours": 4, "optional": true},
      {"label": "Version verticale", "description": "Format 9:16 pour Reels, TikTok, Shorts", "qty": 1, "unit": "vidéo", "hours": 3, "optional": true},
      {"label": "Photos", "description": "Sélection retouchée", "qty": 1, "unit": "forfait", "hours": 6, "optional": true},
      {"label": "Prises de vue au drone", "description": "Selon les autorisations de vol", "qty": 1, "unit": "forfait", "hours": 3, "optional": true}
    ]}$t$::jsonb),
  ('Clip musical', 'Écriture, une journée de tournage, montage et étalonnage. Effets, vertical et making-of en options.', 20, $t${
    "title": "Clip",
    "intro": "Bonjour,\nVoici notre proposition pour le clip : on construit l'idée ensemble, on tourne en une journée, puis on monte et on étalonne.",
    "notes": "Livraison sous 4 semaines après le tournage.",
    "rounds_allowed": 3,
    "lines": [
      {"kind": "section", "label": "Préparation"},
      {"label": "Écriture et découpage", "description": "Idées, découpage technique, liste des plans", "qty": 1, "unit": "forfait", "hours": 6},
      {"label": "Repérages et organisation", "qty": 1, "unit": "forfait", "hours": 4},
      {"kind": "section", "label": "Tournage"},
      {"label": "Tournage", "description": "Équipe de tournage, matériel image compris", "qty": 1, "unit": "jour", "hours": 12},
      {"label": "Location de matériel", "description": "Lumière, optiques spécifiques… selon les besoins", "qty": 1, "unit": "forfait"},
      {"kind": "section", "label": "Post-production"},
      {"label": "Montage", "description": "Tours de retours compris", "qty": 1, "unit": "forfait", "hours": 16},
      {"label": "Étalonnage", "qty": 1, "unit": "forfait", "hours": 6},
      {"label": "Export et livraison", "qty": 1, "unit": "forfait", "hours": 1},
      {"kind": "section", "label": "Options"},
      {"label": "Effets visuels et habillage", "qty": 1, "unit": "forfait", "hours": 6, "optional": true},
      {"label": "Version verticale (extrait)", "description": "Format 9:16 pour les réseaux", "qty": 1, "unit": "vidéo", "hours": 3, "optional": true},
      {"label": "Making-of", "qty": 1, "unit": "vidéo", "hours": 8, "optional": true}
    ]}$t$::jsonb),
  ('Captation de concert', 'Tournage multicaméra du concert entier, son de la console, montage. Extraits réseaux en option.', 30, $t${
    "title": "Captation",
    "intro": "Bonjour,\nVoici notre proposition pour la captation du concert : plusieurs caméras, le son de la console, et un montage du concert entier.",
    "notes": "Livraison sous 3 semaines après le concert.",
    "rounds_allowed": 2,
    "lines": [
      {"kind": "section", "label": "Préparation"},
      {"label": "Préparation technique", "description": "Échange avec la salle et l'ingé son, plan des caméras", "qty": 1, "unit": "forfait", "hours": 3},
      {"kind": "section", "label": "Tournage"},
      {"label": "Captation multicaméra", "description": "Deux opérateurs, trois caméras, son récupéré de la console", "qty": 1, "unit": "jour", "hours": 20},
      {"kind": "section", "label": "Post-production"},
      {"label": "Synchronisation et montage multicaméra", "qty": 1, "unit": "forfait", "hours": 10},
      {"label": "Mixage son", "qty": 1, "unit": "forfait", "hours": 3},
      {"label": "Étalonnage", "qty": 1, "unit": "forfait", "hours": 3},
      {"label": "Export et livraison", "qty": 1, "unit": "forfait", "hours": 1},
      {"kind": "section", "label": "Options"},
      {"label": "Extraits pour les réseaux", "description": "Un morceau par vidéo, format vertical", "qty": 3, "unit": "vidéo", "hours": 2, "optional": true},
      {"label": "Aftermovie du concert", "description": "1 à 2 minutes", "qty": 1, "unit": "vidéo", "hours": 10, "optional": true}
    ]}$t$::jsonb),
  ('Contenus réseaux sociaux', 'Une demi-journée de tournage, trois vidéos verticales sous-titrées.', 40, $t${
    "title": "Vidéos pour les réseaux",
    "intro": "Bonjour,\nVoici notre proposition pour vos contenus : une demi-journée de tournage, puis des vidéos verticales prêtes à publier.",
    "notes": "Livraison sous 2 semaines après le tournage.",
    "rounds_allowed": 2,
    "lines": [
      {"label": "Tournage", "description": "Un opérateur caméra, matériel compris", "qty": 1, "unit": "demi-journée", "hours": 5},
      {"label": "Montage de vidéos verticales", "description": "Format 9:16, 15 à 60 secondes", "qty": 3, "unit": "vidéo", "hours": 3},
      {"label": "Sous-titres", "description": "Incrustés, pour une lecture sans le son", "qty": 3, "unit": "vidéo", "hours": 0.5},
      {"kind": "section", "label": "Options"},
      {"label": "Vidéo supplémentaire", "qty": 1, "unit": "vidéo", "hours": 3, "optional": true},
      {"label": "Miniatures et couvertures", "qty": 3, "unit": "pièce", "hours": 0.5, "optional": true}
    ]}$t$::jsonb),
  ('Vidéo de présentation', 'Interview et plans d''illustration en une journée, un film de 2 à 3 minutes habillé et sous-titré.', 50, $t${
    "title": "Vidéo de présentation",
    "intro": "Bonjour,\nVoici notre proposition pour votre vidéo de présentation : une interview, des images de vos activités, et un film de 2 à 3 minutes.",
    "notes": "Livraison sous 3 semaines après le tournage.",
    "rounds_allowed": 2,
    "lines": [
      {"kind": "section", "label": "Préparation"},
      {"label": "Écriture et préparation de l'interview", "qty": 1, "unit": "forfait", "hours": 6},
      {"kind": "section", "label": "Tournage"},
      {"label": "Tournage de l'interview", "qty": 1, "unit": "demi-journée", "hours": 5},
      {"label": "Plans d'illustration", "description": "Vos lieux, vos équipes, vos activités", "qty": 1, "unit": "demi-journée", "hours": 5},
      {"kind": "section", "label": "Post-production"},
      {"label": "Montage (2 à 3 minutes)", "description": "Tours de retours compris", "qty": 1, "unit": "forfait", "hours": 14},
      {"label": "Habillage graphique et sous-titres", "qty": 1, "unit": "forfait", "hours": 4},
      {"label": "Étalonnage et mixage son", "qty": 1, "unit": "forfait", "hours": 3},
      {"label": "Export et livraison", "qty": 1, "unit": "forfait", "hours": 1},
      {"kind": "section", "label": "Options"},
      {"label": "Version courte (30 secondes)", "qty": 1, "unit": "vidéo", "hours": 3, "optional": true},
      {"label": "Sous-titres en anglais", "qty": 1, "unit": "forfait", "hours": 2, "optional": true}
    ]}$t$::jsonb);
end $$;

-- Chaque mail d'un devis est rattaché au devis (pour le voir et le renvoyer depuis sa fiche)
alter table public.mail_log add column if not exists quote_id uuid references public.quotes(id) on delete set null;
create index if not exists mail_log_quote on public.mail_log (quote_id, at desc);

-- L'adresse IP de la personne. Cloudflare, devant Supabase, écrit lui-même cf-connecting-ip ; le début de
-- x-forwarded-for, lui, peut être inventé par celui qui appelle : on ne s'en sert que si le premier manque.
create or replace function public._client_ip(h jsonb) returns text
language sql immutable as $$
  select nullif(left(trim(coalesce(nullif(trim(h ->> 'cf-connecting-ip'), ''),
    split_part(coalesce(h ->> 'x-forwarded-for', h ->> 'x-real-ip', ''), ',', 1))), 64), '')
$$;

-- Aujourd'hui, à Paris
create or replace function public._today() returns date
language sql stable as $$ select (now() at time zone 'Europe/Paris')::date $$;

-- Montant à la française : 1 234,50 € (espaces insécables)
create or replace function public._eur(x numeric) returns text
language sql immutable as $$
  select case when x < 0 then '-' else '' end
    || regexp_replace(split_part(t, '.', 1), '(\d)(?=(\d{3})+$)', '\1' || chr(160), 'g') || ',' || split_part(t, '.', 2) || chr(160) || '€'
  from (select to_char(abs(round(coalesce(x, 0), 2)), 'FM999999999990.00') as t) s
$$;

-- Vérifie et nettoie les lignes d'un devis
create or replace function public._clean_lines(p jsonb) returns jsonb
language plpgsql immutable as $$
declare
  res jsonb := '[]'::jsonb;
  l jsonb;
  q numeric;
  pr numeric;
  co numeric;
  hr numeric;
  di numeric;
  opt boolean;
begin
  if p is null or jsonb_typeof(p) <> 'array' then return '[]'::jsonb; end if;
  if jsonb_array_length(p) > 150 then raise exception 'Trop de lignes (150 au plus).'; end if;
  for l in select * from jsonb_array_elements(p) loop
    if jsonb_typeof(l) <> 'object' or coalesce(trim(l ->> 'label'), '') = '' then continue; end if;
    -- Un titre de partie (« Tournage », « Post-production »…) : pas de montant
    if (l ->> 'kind') = 'section' then
      res := res || jsonb_build_array(jsonb_build_object('kind', 'section', 'label', left(trim(l ->> 'label'), 200)));
      continue;
    end if;
    -- Une note dans le tableau (« Hébergement et repas pris en charge par nos équipes ») : pas de montant
    if (l ->> 'kind') = 'note' then
      res := res || jsonb_build_array(jsonb_build_object('kind', 'note', 'label', left(trim(l ->> 'label'), 600)));
      continue;
    end if;
    begin
      q := coalesce(nullif(trim(l ->> 'qty'), '')::numeric, 1);
      pr := coalesce(nullif(trim(l ->> 'unit_price'), '')::numeric, 0);
      co := nullif(trim(l ->> 'unit_cost'), '')::numeric;
      hr := nullif(trim(l ->> 'hours'), '')::numeric;
      di := coalesce(nullif(trim(l ->> 'discount'), '')::numeric, 0);
    exception when others then
      raise exception 'Nombre illisible sur la ligne « % ».', left(l ->> 'label', 60);
    end;
    if q < 0 or q > 100000 then raise exception 'Quantité invalide sur la ligne « % ».', left(l ->> 'label', 60); end if;
    if abs(pr) > 1000000 or (co is not null and (co < 0 or co > 1000000)) then
      raise exception 'Prix invalide sur la ligne « % ».', left(l ->> 'label', 60);
    end if;
    if hr is not null and (hr < 0 or hr > 10000) then raise exception 'Temps invalide sur la ligne « % ».', left(l ->> 'label', 60); end if;
    if di < 0 or di > 100 then raise exception 'Remise invalide sur la ligne « % » (entre 0 et 100 %%).', left(l ->> 'label', 60); end if;
    opt := coalesce(l ->> 'optional' = 'true', false);
    res := res || jsonb_build_array(jsonb_build_object(
      'label', left(trim(l ->> 'label'), 300),
      'description', left(coalesce(l ->> 'description', ''), 2000),
      'qty', round(q, 2),
      'unit', coalesce(nullif(left(trim(coalesce(l ->> 'unit', '')), 30), ''), 'forfait'),
      'discount', round(di, 2),
      'unit_price', round(pr, 2),
      'unit_cost', round(co, 2),
      'hours', round(hr, 2),
      'optional', opt,
      'included', case when opt then coalesce(l ->> 'included' = 'true', false) else true end
    ));
  end loop;
  return res;
end $$;

-- Les totaux d'un devis (les options non retenues ne comptent pas). Même calcul dans devis/devis.js (client) et espace/espace.js (équipe).
drop function if exists public._quote_totals(jsonb, numeric, text, numeric, numeric);
create or replace function public._quote_totals(p_lines jsonb, p_discount numeric, p_vat_mode text, p_vat_rate numeric, p_deposit numeric,
  p_cost_rate numeric default null)
returns jsonb
language plpgsql immutable as $$
declare
  l jsonb;
  sub numeric := 0;
  opt numeric := 0;
  direct numeric := 0;
  hrs numeric := 0;
  has_cost boolean := false;
  has_hours boolean := false;
  line numeric;
  disc numeric;
  net numeric;
  vat numeric;
  total numeric;
  ctime numeric := 0;
  known boolean;
  gline numeric;
  gross numeric := 0;
begin
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    if (l ->> 'kind') in ('section', 'note') then continue; end if;
    -- Le prix de la ligne, puis sa remise (100 % = offert)
    gline := round((l ->> 'qty')::numeric * (l ->> 'unit_price')::numeric, 2);
    line := round(gline * (1 - coalesce((l ->> 'discount')::numeric, 0) / 100), 2);
    if (l ->> 'optional') = 'true' and (l ->> 'included') is distinct from 'true' then
      opt := opt + line;
      continue;
    end if;
    gross := gross + gline;
    sub := sub + line;
    if l ->> 'unit_cost' is not null then
      direct := direct + round((l ->> 'qty')::numeric * (l ->> 'unit_cost')::numeric, 2);
      has_cost := true;
    end if;
    if l ->> 'hours' is not null then
      hrs := hrs + (l ->> 'qty')::numeric * (l ->> 'hours')::numeric;
      has_hours := true;
    end if;
  end loop;
  disc := round(sub * coalesce(p_discount, 0) / 100, 2);
  net := sub - disc;
  vat := case when p_vat_mode = 'assujetti' then round(net * coalesce(p_vat_rate, 0) / 100, 2) else 0 end;
  total := net + vat;
  if has_hours and p_cost_rate is not null then ctime := round(hrs * p_cost_rate, 2); end if;
  known := has_cost or (has_hours and p_cost_rate is not null);
  return jsonb_build_object(
    'gross', gross, 'offered', gross - sub,
    'subtotal', sub, 'discount', disc, 'net', net, 'vat', vat, 'total', total,
    'deposit', round(total * coalesce(p_deposit, 0) / 100, 2),
    'options_left', opt,
    -- Interne : temps estimé, coût de revient (frais + temps), marge, et ce que le devis paie de l'heure
    'hours', case when has_hours then round(hrs, 2) end,
    'cost_direct', case when has_cost then direct end,
    'cost_time', case when has_hours and p_cost_rate is not null then ctime end,
    'cost', case when known then direct + ctime end,
    'margin', case when known then net - direct - ctime end,
    'hour_rate', case when has_hours and hrs > 0 then round((net - direct) / hrs, 2) end
  );
end $$;

-- Prochain numéro. Le compteur est verrouillé jusqu'à la fin de l'opération : si elle échoue, il n'avance pas (pas de trou).
create or replace function public._next_number(p_kind text) returns text
language plpgsql security definer set search_path = public as $$
declare
  y int := extract(year from public._today())::int;
  n int;
begin
  insert into public.doc_counters (kind, year, last) values (p_kind, y, 1)
    on conflict (kind, year) do update set last = public.doc_counters.last + 1
    returning last into n;
  return p_kind || '-' || y || '-' || lpad(n::text, 3, '0');
end $$;

-- Les mentions de l'association, telles que le client les voit
create or replace function public._org_public() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('name', name, 'legal_form', legal_form, 'address', address, 'siret', siret, 'rna', rna, 'ape', ape,
    'email', email, 'phone', phone, 'website', website, 'vat_number', vat_number, 'vat_mention', vat_mention,
    'iban', iban, 'bic', bic, 'payment_days', payment_days, 'terms', terms)
  from public.org_settings where id = 1
$$;

-- Les lignes et les totaux tels que le client les voit : jamais le temps, les coûts ni la marge
create or replace function public._lines_public(p jsonb) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_agg(x - 'unit_cost' - 'hours' order by o), '[]'::jsonb)
  from jsonb_array_elements(coalesce(p, '[]'::jsonb)) with ordinality as t(x, o)
$$;
create or replace function public._totals_public(t jsonb) returns jsonb
language sql immutable as $$
  select jsonb_build_object('gross', t -> 'gross', 'offered', t -> 'offered',
    'subtotal', t -> 'subtotal', 'discount', t -> 'discount', 'net', t -> 'net', 'vat', t -> 'vat',
    'total', t -> 'total', 'deposit', t -> 'deposit', 'options_left', t -> 'options_left')
$$;

-- Ce que le client voit d'un devis (pour savoir si une modification en fait une nouvelle révision)
create or replace function public._quote_content(q public.quotes) returns jsonb
language sql immutable as $$
  select jsonb_build_object('c', q.client, 't', q.title, 'ed', q.event_date, 'ep', q.event_place, 'i', q.intro,
    'l', public._lines_public(q.lines),
    'd', q.discount_pct, 'dl', q.discount_label, 'dp', q.deposit_pct, 'v', q.vat_mode, 'vr', q.vat_rate,
    'r', q.rounds_allowed, 'vu', q.valid_until, 'n', q.notes,
    'ee', q.event_end, 'en', q.event_note, 'lv', q.deliverables, 'g', q.gift_note)
$$;

-- Droits : tout est réservé à l'équipe
alter table public.org_settings enable row level security;
alter table public.doc_counters enable row level security;
alter table public.clients enable row level security;
alter table public.catalog_items enable row level security;
alter table public.quotes enable row level security;
alter table public.invoices enable row level security;
revoke all on public.org_settings, public.doc_counters, public.clients, public.catalog_items, public.quotes, public.invoices
  from anon, authenticated;

grant select on public.org_settings to authenticated;
grant update (name, legal_form, address, siret, rna, ape, email, phone, website, vat_mode, vat_rate, vat_number, vat_mention,
  iban, bic, deposit_pct, validity_days, payment_days, terms, quote_prefix, updated_at) on public.org_settings to authenticated;
drop policy if exists org_team_read on public.org_settings;
create policy org_team_read on public.org_settings for select to authenticated using (public.is_team());
drop policy if exists org_team_update on public.org_settings;
create policy org_team_update on public.org_settings for update to authenticated using (public.is_team()) with check (public.is_team());

grant select, insert, update, delete on public.clients, public.catalog_items to authenticated;
drop policy if exists clients_team on public.clients;
create policy clients_team on public.clients for all to authenticated using (public.is_team()) with check (public.is_team());
drop policy if exists catalog_team on public.catalog_items;
create policy catalog_team on public.catalog_items for all to authenticated using (public.is_team()) with check (public.is_team());

-- Devis et factures : lecture directe pour l'équipe ; toute écriture passe par les fonctions ci-dessous (règles métier)
grant select on public.quotes, public.invoices to authenticated;
drop policy if exists quotes_team_read on public.quotes;
create policy quotes_team_read on public.quotes for select to authenticated using (public.is_team());
drop policy if exists invoices_team_read on public.invoices;
create policy invoices_team_read on public.invoices for select to authenticated using (public.is_team());

-- Enregistrer un devis (nouveau, brouillon, ou déjà envoyé : le client voit alors la nouvelle révision au même lien).
-- Un devis accepté, refusé ou annulé est figé : seules les notes internes restent modifiables.
create or replace function public.quote_save(p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  st public.org_settings%rowtype;
  q public.quotes%rowtype;
  n public.quotes%rowtype;
  qid uuid := nullif(p ->> 'id', '')::uuid;
  cid uuid := nullif(p ->> 'client_id', '')::uuid;
  c jsonb := coalesce(p -> 'client', '{}'::jsonb);
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select * into st from public.org_settings where id = 1;
  if qid is not null then
    select * into q from public.quotes where id = qid for update;
    if not found then raise exception 'Devis introuvable.'; end if;
    if q.status not in ('draft', 'sent', 'viewed', 'expired') then
      update public.quotes set internal_notes = left(coalesce(p ->> 'internal_notes', q.internal_notes), 4000), updated_at = now() where id = qid;
      return qid;
    end if;
  end if;

  -- Le client : copié dans le devis (le devis ne change pas si la fiche change), et rangé dans le carnet si demandé
  n.client := jsonb_build_object(
    'org', left(trim(coalesce(c ->> 'org', '')), 200), 'name', left(trim(coalesce(c ->> 'name', '')), 200),
    'email', lower(left(trim(coalesce(c ->> 'email', '')), 200)), 'phone', left(trim(coalesce(c ->> 'phone', '')), 40),
    'address', left(trim(coalesce(c ->> 'address', '')), 500), 'siren', left(trim(coalesce(c ->> 'siren', '')), 20),
    'is_pro', coalesce(c ->> 'is_pro', 'true') <> 'false');
  if (n.client ->> 'email') <> '' and (n.client ->> 'email') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'L''email du client n''a pas l''air valide.';
  end if;
  if cid is not null and not exists (select 1 from public.clients where id = cid) then cid := null; end if;
  if coalesce(p ->> 'save_client', 'false') = 'true' and length((n.client ->> 'org') || (n.client ->> 'name')) > 0 then
    if cid is null then
      insert into public.clients (org, name, email, phone, address, siren, is_pro)
        values (n.client ->> 'org', n.client ->> 'name', n.client ->> 'email', n.client ->> 'phone', n.client ->> 'address',
                n.client ->> 'siren', (n.client ->> 'is_pro')::boolean)
        returning id into cid;
    else
      update public.clients set org = n.client ->> 'org', name = n.client ->> 'name', email = n.client ->> 'email',
        phone = n.client ->> 'phone', address = n.client ->> 'address', siren = n.client ->> 'siren',
        is_pro = (n.client ->> 'is_pro')::boolean
      where id = cid;
    end if;
  end if;

  begin
    n.title := left(trim(coalesce(p ->> 'title', '')), 200);
    n.event_date := nullif(p ->> 'event_date', '')::date;
    n.event_place := left(trim(coalesce(p ->> 'event_place', '')), 200);
    n.event_end := nullif(p ->> 'event_end', '')::date;
    n.event_note := left(trim(coalesce(p ->> 'event_note', '')), 300);
    n.deliverables := left(trim(coalesce(p ->> 'deliverables', '')), 2000);
    n.gift_note := left(trim(coalesce(p ->> 'gift_note', '')), 600);
    n.intro := left(coalesce(p ->> 'intro', ''), 4000);
    n.notes := left(coalesce(p ->> 'notes', ''), 4000);
    n.internal_notes := left(coalesce(p ->> 'internal_notes', ''), 4000);
    n.discount_pct := coalesce(nullif(p ->> 'discount_pct', '')::numeric, 0);
    n.discount_label := left(trim(coalesce(p ->> 'discount_label', '')), 120);
    n.deposit_pct := coalesce(nullif(p ->> 'deposit_pct', '')::numeric, q.deposit_pct, st.deposit_pct);
    n.vat_mode := coalesce(nullif(p ->> 'vat_mode', ''), q.vat_mode, st.vat_mode);
    n.vat_rate := coalesce(nullif(p ->> 'vat_rate', '')::numeric, q.vat_rate, st.vat_rate);
    n.rounds_allowed := coalesce(nullif(p ->> 'rounds_allowed', '')::int, q.rounds_allowed, 2);
    n.auto_project := coalesce(p ->> 'auto_project', 'true') <> 'false';
    n.valid_until := coalesce(nullif(p ->> 'valid_until', '')::date, q.valid_until, public._today() + st.validity_days);
    n.cost_rate := coalesce(nullif(p ->> 'cost_rate', '')::numeric, q.cost_rate, (select cost_hour from public.pricing where id = 1));
    n.sell_rate := coalesce(nullif(p ->> 'sell_rate', '')::numeric, q.sell_rate, (select sell_hour from public.pricing where id = 1));
  exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation or numeric_value_out_of_range then
    raise exception 'Une date ou un nombre du devis est illisible.';
  end;
  if n.discount_pct not between 0 and 100 or n.deposit_pct not between 0 and 100 or n.vat_rate not between 0 and 100 then
    raise exception 'Remise, acompte et TVA : entre 0 et 100 %%.';
  end if;
  if n.rounds_allowed not between 0 and 20 then raise exception 'Tours de retours : entre 0 et 20.'; end if;
  if n.event_end is not null and n.event_date is not null and n.event_end < n.event_date then
    raise exception 'La fin de l''événement est avant son début.';
  end if;
  if n.vat_mode not in ('franchise', 'assujetti') then raise exception 'Régime de TVA inconnu.'; end if;
  if coalesce(n.cost_rate, 0) not between 0 and 10000 or coalesce(n.sell_rate, 0) not between 0 and 10000 then
    raise exception 'Taux horaire invalide.';
  end if;
  n.lines := public._clean_lines(p -> 'lines');
  n.totals := public._quote_totals(n.lines, n.discount_pct, n.vat_mode, n.vat_rate, n.deposit_pct, n.cost_rate);

  if qid is null then
    insert into public.quotes (number, status, client_id, client, title, event_date, event_place, intro, lines, discount_pct, discount_label,
      deposit_pct, vat_mode, vat_rate, rounds_allowed, auto_project, valid_until, notes, internal_notes, totals, cost_rate, sell_rate,
      event_end, event_note, deliverables, gift_note, public_token, created_by)
    values (public._next_number(coalesce(nullif(st.quote_prefix, ''), 'D')), 'draft', cid, n.client, n.title, n.event_date, n.event_place, n.intro, n.lines, n.discount_pct,
      n.discount_label, n.deposit_pct, n.vat_mode, n.vat_rate, n.rounds_allowed, n.auto_project, n.valid_until, n.notes, n.internal_notes,
      n.totals, n.cost_rate, n.sell_rate, n.event_end, n.event_note, n.deliverables, n.gift_note,
      encode(extensions.gen_random_bytes(24), 'hex'), public.my_name(null))
    returning id into qid;
    return qid;
  end if;

  n.id := qid;
  update public.quotes set
    client_id = cid, client = n.client, title = n.title, event_date = n.event_date, event_place = n.event_place, intro = n.intro,
    lines = n.lines, discount_pct = n.discount_pct, discount_label = n.discount_label, deposit_pct = n.deposit_pct,
    vat_mode = n.vat_mode, vat_rate = n.vat_rate, rounds_allowed = n.rounds_allowed, auto_project = n.auto_project,
    valid_until = n.valid_until, notes = n.notes, internal_notes = n.internal_notes, totals = n.totals,
    cost_rate = n.cost_rate, sell_rate = n.sell_rate,
    event_end = n.event_end, event_note = n.event_note, deliverables = n.deliverables, gift_note = n.gift_note,
    revision = q.revision + case when q.status <> 'draft' and public._quote_content(q) is distinct from public._quote_content(n) then 1 else 0 end,
    -- Prolonger un devis expiré le remet en circulation
    status = case when q.status = 'expired' and n.valid_until >= public._today()
                  then case when q.first_viewed_at is not null then 'viewed' else 'sent' end else q.status end,
    updated_at = now()
  where id = qid;
  return qid;
end $$;

-- Les mails des devis et des factures (au client, ou à la boîte de l'équipe). N'échoue jamais.
create or replace function public._notify_quote(p_kind text, qid uuid, p_inv uuid default null) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  c jsonb := public._mail_conf();
  q public.quotes%rowtype;
  inv public.invoices%rowtype;
  org jsonb;
  link text;
  t text;
  who text;
  client_to jsonb;
  crew jsonb;
  foot_client text;
  foot_team text := 'BORDZZ &middot; espace équipe<br>Notification envoyée à la boîte de l''équipe.';
  ttc text;
  lid bigint := coalesce((select max(id) from public.mail_log), 0);
begin
  select * into q from public.quotes where id = qid;
  if not found then return; end if;
  org := coalesce(q.org_snapshot, public._org_public());
  link := 'https://bordzz.fr/devis/?t=' || q.public_token;
  t := public._esc(coalesce(nullif(q.title, ''), 'votre projet'));
  who := public._esc(coalesce(nullif(q.client ->> 'org', ''), nullif(q.client ->> 'name', ''), 'le client'));
  ttc := case when q.vat_mode = 'assujetti' then ' TTC' else '' end;
  client_to := jsonb_build_array(jsonb_build_object('email', q.client ->> 'email', 'name', q.client ->> 'name'));
  crew := jsonb_build_array(jsonb_build_object('email', coalesce(nullif(c ->> 'team_inbox', ''), org ->> 'email'), 'name', 'BORDZZ'));
  foot_client := public._esc(org ->> 'name') || ' &middot; ' || public._esc(org ->> 'legal_form') || ' &middot; SIRET ' || public._esc(org ->> 'siret')
    || '<br>Une question&nbsp;? Répondez simplement à ce mail.';

  if p_kind = 'quote' then
    perform public._send_mails('quote', null, client_to,
      'Devis ' || q.number || ' · ' || coalesce(nullif(q.title, ''), org ->> 'name'),
      'Devis ' || q.number || case when q.revision > 0 then ' &middot; révision ' || q.revision else '' end, t,
      public._p('Bonjour[[prenom]],')
        || public._p('Voici notre devis pour ' || t || '&nbsp;: <b>' || public._eur((q.totals ->> 'total')::numeric) || ttc || '</b>.')
        || public._p('Sur la page du devis, vous pouvez cocher les options qui vous intéressent, le télécharger en PDF et nous donner votre accord en ligne. '
           || 'Il est valable jusqu''au ' || to_char(q.valid_until, 'DD/MM/YYYY') || '.'),
      'Voir le devis', link, foot_client);

  elsif p_kind = 'quote_accepted' then
    perform public._send_mails('quote_accepted', null, crew,
      'Devis ' || q.number || ' accepté · ' || public._eur((q.totals ->> 'total')::numeric) || ttc,
      'Devis accepté', t,
      public._p('<b>' || public._esc(q.accepted_name) || '</b> (' || who || ') a donné son accord pour le devis <b>' || q.number || '</b> le '
           || public._fr_date(q.accepted_at) || '&nbsp;: <b>' || public._eur((q.totals ->> 'total')::numeric) || ttc || '</b>'
           || case when (q.totals ->> 'deposit')::numeric > 0 then ', dont ' || public._eur((q.totals ->> 'deposit')::numeric) || ' d''acompte' else '' end || '.')
        || public._p(case when q.project_id is not null
             then 'L''espace client du projet est créé (' || q.rounds_allowed || ' tour' || case when q.rounds_allowed > 1 then 's' else '' end
                  || ' de retours). Le code du projet est sur la fiche du devis&nbsp;: transmettez-le au client.'
             else 'Pensez à créer l''espace client du projet si besoin.' end)
        || public._p('Prochaine étape&nbsp;: la facture d''acompte, en un clic depuis la fiche du devis.'),
      'Ouvrir le devis', 'https://bordzz.fr/espace/?devis=' || q.id, foot_team);
    perform public._send_mails('quote_accept_receipt', null, client_to,
      'Votre accord pour le devis ' || q.number || ' est bien enregistré',
      'Bon pour accord', t,
      public._p('Bonjour[[prenom]],')
        || public._p('Merci&nbsp;! L''accord de ' || public._esc(q.accepted_name) || ' pour le devis ' || q.number || ' ('
           || public._eur((q.totals ->> 'total')::numeric) || ttc || ') est enregistré depuis le ' || public._fr_date(q.accepted_at)
           || '. Nous revenons vers vous très vite pour la suite.')
        || public._p('Le devis accepté reste disponible au même lien, à télécharger en PDF.')
        || public._alert('<b>Ce n''était pas vous&nbsp;?</b> Répondez tout de suite à ce mail.'),
      'Voir le devis accepté', link, foot_client);

  elsif p_kind = 'quote_refused' then
    perform public._send_mails('quote_refused', null, crew,
      'Devis ' || q.number || ' refusé', 'Devis refusé', t,
      public._p('Le devis <b>' || q.number || '</b> (' || who || ') a été refusé en ligne.')
        || case when coalesce(q.refused_reason, '') <> '' then public._p('<b>Raison donnée&nbsp;:</b> ' || public._esc(q.refused_reason)) else '' end,
      'Ouvrir le devis', 'https://bordzz.fr/espace/?devis=' || q.id, foot_team);

  elsif p_kind = 'quote_message' then
    perform public._send_mails('quote_message', null, crew,
      'Devis ' || q.number || ' : demande du client', 'Demande du client', t,
      public._p('<b>' || who || '</b>' || case when coalesce(q.client ->> 'email', '') <> '' then ' (' || public._esc(q.client ->> 'email') || ')' else '' end
           || ' a écrit au sujet du devis <b>' || q.number || '</b>&nbsp;:')
        || public._alert(replace(public._esc(q.messages -> -1 ->> 'text'), E'\n', '<br>'))
        || public._p('Répondez-lui, puis modifiez le devis si besoin&nbsp;: il verra la nouvelle version au même lien.'),
      'Ouvrir le devis', 'https://bordzz.fr/espace/?devis=' || q.id, foot_team);

  elsif p_kind = 'quote_remind' then
    perform public._send_mails('quote_remind', null, client_to,
      'Devis ' || q.number || ' · ' || coalesce(nullif(q.title, ''), org ->> 'name'),
      'Devis ' || q.number, t,
      public._p(replace(public._esc(q.messages -> -1 ->> 'text'), E'\n', '<br>'))
        || public._p('Le devis (' || public._eur((q.totals ->> 'total')::numeric) || ttc || ') est valable jusqu''au '
           || to_char(q.valid_until, 'DD/MM/YYYY') || '.'),
      'Voir le devis', link, foot_client);

  elsif p_kind = 'invoice' then
    select * into inv from public.invoices where id = p_inv;
    if not found then return; end if;
    perform public._send_mails('invoice', null, client_to,
      case when inv.kind = 'avoir' then 'Avoir ' else 'Facture ' end || inv.number || ' · ' || coalesce(nullif(q.title, ''), org ->> 'name'),
      case inv.kind when 'acompte' then 'Facture d''acompte' when 'solde' then 'Facture de solde' when 'avoir' then 'Avoir' else 'Facture' end
        || ' ' || inv.number, t,
      public._p('Bonjour[[prenom]],')
        || case when inv.kind = 'avoir' then
             public._p('Voici l''avoir ' || inv.number || ', qui annule la facture ' || coalesce(inv.snapshot ->> 'refers_to_number', '') || ' ('
               || public._eur(abs(inv.total)) || ttc || ').')
           else
             public._p('Voici la ' || case inv.kind when 'acompte' then 'facture d''acompte' when 'solde' then 'facture de solde' else 'facture' end
               || ' ' || inv.number || ' pour ' || t || '&nbsp;: <b>' || public._eur(inv.total) || ttc || '</b>, '
               || case when inv.due <= public._today() then 'à régler dès réception' else 'à régler avant le ' || to_char(inv.due, 'DD/MM/YYYY') end || '.')
             || case when coalesce(org ->> 'iban', '') <> '' then
                  public._p('Par virement&nbsp;: IBAN <b>' || public._esc(org ->> 'iban') || '</b>'
                    || case when coalesce(org ->> 'bic', '') <> '' then ' &middot; BIC ' || public._esc(org ->> 'bic') else '' end
                    || ', en indiquant la référence <b>' || inv.number || '</b>.')
                else '' end
           end,
      'Voir et télécharger', link || '&f=' || inv.number, foot_client);
  end if;
  -- Rattacher au devis les mails qui viennent de partir
  update public.mail_log set quote_id = qid where id > lid and project_id is null and quote_id is null;
exception when others then
  begin
    insert into public.mail_log (kind, subject, error, quote_id) values (p_kind, coalesce(q.number, ''), 'Erreur : ' || sqlerrm, qid);
  exception when others then null;
  end;
end $$;

-- Envoyer le devis au client, par mail avec le lien (on peut le renvoyer, par exemple après une révision)
create or replace function public.quote_send(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes%rowtype;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select * into q from public.quotes where id = p_id for update;
  if not found then raise exception 'Devis introuvable.'; end if;
  if q.status not in ('draft', 'sent', 'viewed') then raise exception 'Ce devis ne peut plus être envoyé.'; end if;
  if coalesce(q.client ->> 'email', '') = '' then raise exception 'Ajoutez l''email du client avant d''envoyer.'; end if;
  if jsonb_array_length(q.lines) = 0 then raise exception 'Le devis n''a aucune ligne.'; end if;
  if q.valid_until < public._today() then raise exception 'La date de validité est passée : prolongez-la avant d''envoyer.'; end if;
  update public.quotes set status = case when status = 'viewed' then 'viewed' else 'sent' end,
    sent_at = now(), reminded_at = null, updated_at = now() where id = p_id;
  perform public._notify_quote('quote', p_id);
  return 'https://bordzz.fr/devis/?t=' || q.public_token;
end $$;

-- Marquer comme envoyé sans mail (lien envoyé à la main : WhatsApp, Instagram…)
create or replace function public.quote_mark_sent(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes%rowtype;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select * into q from public.quotes where id = p_id for update;
  if not found then raise exception 'Devis introuvable.'; end if;
  if jsonb_array_length(q.lines) = 0 then raise exception 'Le devis n''a aucune ligne.'; end if;
  if q.status = 'draft' then update public.quotes set status = 'sent', sent_at = now(), updated_at = now() where id = p_id; end if;
  return 'https://bordzz.fr/devis/?t=' || q.public_token;
end $$;

-- Copier un devis (nouveau numéro, nouveau lien, en brouillon)
create or replace function public.quote_duplicate(p_id uuid) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  q public.quotes%rowtype;
  st public.org_settings%rowtype;
  v_lines jsonb;
  nid uuid;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select * into q from public.quotes where id = p_id;
  if not found then raise exception 'Devis introuvable.'; end if;
  select * into st from public.org_settings where id = 1;
  -- Les options reprennent leur état « non cochée »
  select coalesce(jsonb_agg(case when (l ->> 'optional') = 'true' then l || '{"included": false}'::jsonb else l end order by o), '[]'::jsonb)
    into v_lines from jsonb_array_elements(q.lines) with ordinality as x(l, o);
  insert into public.quotes (number, status, client_id, client, title, event_date, event_place, intro, lines, discount_pct, discount_label,
    deposit_pct, vat_mode, vat_rate, rounds_allowed, auto_project, valid_until, notes, internal_notes, totals, cost_rate, sell_rate,
    event_note, deliverables, gift_note, public_token, created_by)
  values (public._next_number(coalesce(nullif(st.quote_prefix, ''), 'D')), 'draft', q.client_id, q.client, q.title, null, q.event_place, q.intro, v_lines, q.discount_pct,
    q.discount_label, q.deposit_pct, q.vat_mode, q.vat_rate, q.rounds_allowed, q.auto_project, public._today() + st.validity_days, q.notes,
    left('Copie de ' || q.number || case when q.internal_notes <> '' then E'\n' || q.internal_notes else '' end, 4000),
    public._quote_totals(v_lines, q.discount_pct, q.vat_mode, q.vat_rate, q.deposit_pct, q.cost_rate), q.cost_rate, q.sell_rate,
    q.event_note, q.deliverables, q.gift_note, encode(extensions.gen_random_bytes(24), 'hex'), public.my_name(null))
  returning id into nid;
  return nid;
end $$;

-- Recalcule l'état d'un devis accepté d'après ses factures : accepté → facturé → payé
create or replace function public._quote_refresh(qid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  s text;
  has_final boolean;
  all_paid boolean;
  v text;
begin
  select status into s from public.quotes where id = qid;
  if s not in ('accepted', 'invoiced', 'paid') then return; end if;
  select exists (select 1 from public.invoices where quote_id = qid and kind in ('solde', 'totale') and cancelled_at is null),
         not exists (select 1 from public.invoices where quote_id = qid and kind <> 'avoir' and cancelled_at is null and paid_at is null)
    into has_final, all_paid;
  v := case when not has_final then 'accepted' when all_paid then 'paid' else 'invoiced' end;
  update public.quotes set status = v, updated_at = now() where id = qid and status <> v;
end $$;

-- « Bon pour accord » : le nom tapé, les options choisies, l'heure, l'adresse IP. Crée l'espace client du projet.
create or replace function public._quote_accept(qid uuid, p_name text, p_chosen int[], p_via text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  q public.quotes%rowtype;
  v_lines jsonb := '[]'::jsonb;
  l jsonb;
  i int := 0;
  v_totals jsonb;
  v_code text;
  pid uuid;
  b bytea;
  h jsonb;
  ip text;
begin
  select * into q from public.quotes where id = qid for update;
  for l in select * from jsonb_array_elements(q.lines) loop
    v_lines := v_lines || jsonb_build_array(l || jsonb_build_object('included',
      case when (l ->> 'optional') = 'true' then i = any (coalesce(p_chosen, '{}')) else true end));
    i := i + 1;
  end loop;
  v_totals := public._quote_totals(v_lines, q.discount_pct, q.vat_mode, q.vat_rate, q.deposit_pct, q.cost_rate);
  -- La preuve de l'accord : adresse IP et navigateur (en-têtes transmis par Supabase)
  begin
    h := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then h := null;
  end;
  ip := public._client_ip(h);
  -- L'espace client du projet, avec un code à 6 chiffres que seule l'équipe voit
  pid := q.project_id;
  if q.auto_project and (pid is null or not exists (select 1 from public.projects where id = pid)) then
    b := extensions.gen_random_bytes(3);
    v_code := lpad(((get_byte(b, 0) * 65536 + get_byte(b, 1) * 256 + get_byte(b, 2)) % 1000000)::text, 6, '0');
    begin
      pid := public._create_project_core(coalesce(nullif(q.title, ''), q.number),
        coalesce(nullif(q.client ->> 'org', ''), nullif(q.client ->> 'name', ''), 'Client'), q.rounds_allowed, v_code,
        case when coalesce(q.client ->> 'email', '') <> ''
          then jsonb_build_array(jsonb_build_object('email', q.client ->> 'email', 'name', coalesce(q.client ->> 'name', '')))
          else '[]'::jsonb end);
    exception when others then
      pid := null;
      v_code := null;
    end;
  else
    v_code := q.project_code;
  end if;
  update public.quotes set status = 'accepted', accepted_at = now(), accepted_name = left(trim(p_name), 120), accepted_via = p_via,
    accepted_meta = jsonb_build_object('ip', ip, 'forwarded', left(h ->> 'x-forwarded-for', 300), 'agent', left(coalesce(h ->> 'user-agent', ''), 300), 'by', case when p_via = 'équipe' then public.my_name(null) end),
    accepted_snapshot = jsonb_build_object('lines', q.lines, 'totals', q.totals, 'revision', q.revision),
    lines = v_lines, totals = v_totals, org_snapshot = public._org_public(),
    project_id = pid, project_code = v_code, updated_at = now()
  where id = qid;
end $$;

-- L'équipe enregistre un accord donné hors du lien (signature papier, mail…). Les options cochées dans le devis sont retenues.
create or replace function public.quote_mark_accepted(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes%rowtype;
  chosen int[];
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Indiquez qui a donné son accord.'; end if;
  select * into q from public.quotes where id = p_id for update;
  if not found then raise exception 'Devis introuvable.'; end if;
  if q.status not in ('draft', 'sent', 'viewed', 'expired') then raise exception 'Ce devis ne peut pas être marqué accepté.'; end if;
  if jsonb_array_length(q.lines) = 0 then raise exception 'Le devis n''a aucune ligne.'; end if;
  select coalesce(array_agg(o - 1), '{}') into chosen
    from jsonb_array_elements(q.lines) with ordinality as x(l, o) where (l ->> 'optional') = 'true' and (l ->> 'included') = 'true';
  perform public._quote_accept(p_id, p_name, chosen, 'équipe');
end $$;

-- Annuler, rouvrir, supprimer un brouillon, revenir sur un accord
create or replace function public.quote_set_status(p_id uuid, p_action text) returns void
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes%rowtype;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select * into q from public.quotes where id = p_id for update;
  if not found then raise exception 'Devis introuvable.'; end if;
  if p_action = 'cancel' then
    if exists (select 1 from public.invoices where quote_id = p_id and kind <> 'avoir' and cancelled_at is null) then
      raise exception 'Ce devis a des factures : annulez-les d''abord par un avoir.';
    end if;
    update public.quotes set status = 'cancelled', updated_at = now() where id = p_id;
  elsif p_action = 'reopen' then
    if q.status not in ('refused', 'cancelled', 'expired') then raise exception 'Ce devis ne peut pas être rouvert.'; end if;
    update public.quotes set status = 'draft', refused_at = null, refused_reason = null,
      valid_until = greatest(valid_until, public._today() + (select validity_days from public.org_settings where id = 1)), updated_at = now()
    where id = p_id;
  elsif p_action = 'unaccept' then
    if q.status <> 'accepted' then raise exception 'Ce devis n''est pas (ou plus seulement) accepté.'; end if;
    if exists (select 1 from public.invoices where quote_id = p_id and kind <> 'avoir' and cancelled_at is null) then
      raise exception 'Ce devis a des factures : annulez-les d''abord par un avoir.';
    end if;
    -- Le projet créé reste (il sera réutilisé si le devis est de nouveau accepté)
    update public.quotes set status = case when sent_at is null then 'draft' when first_viewed_at is null then 'sent' else 'viewed' end,
      lines = coalesce(accepted_snapshot -> 'lines', lines), totals = coalesce(accepted_snapshot -> 'totals', totals),
      accepted_at = null, accepted_name = null, accepted_via = null, accepted_meta = null, accepted_snapshot = null, org_snapshot = null,
      valid_until = greatest(valid_until, public._today()), updated_at = now()
    where id = p_id;
  elsif p_action = 'delete' then
    if q.status <> 'draft' or q.sent_at is not null or q.accepted_at is not null then
      raise exception 'Seul un brouillon jamais envoyé peut être supprimé (sinon : l''annuler).';
    end if;
    delete from public.quotes where id = p_id;
  else
    raise exception 'Action inconnue.';
  end if;
end $$;

-- Facturer un devis accepté : la facture d'acompte, puis la facture finale (solde, ou facture unique s'il n'y a pas eu d'acompte)
create or replace function public.invoice_create(p_quote uuid, p_kind text, p_send boolean default true) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes%rowtype;
  st public.org_settings%rowtype;
  v_kind text;
  v_num text;
  v_net numeric;
  v_vat numeric;
  v_total numeric;
  v_due date;
  deps jsonb;
  dep_net numeric;
  dep_vat numeric;
  dep_total numeric;
  iid uuid;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select * into q from public.quotes where id = p_quote for update;
  if not found then raise exception 'Devis introuvable.'; end if;
  if q.status not in ('accepted', 'invoiced', 'paid') then raise exception 'Le devis doit être accepté avant d''être facturé.'; end if;
  if exists (select 1 from public.invoices where quote_id = q.id and kind in ('solde', 'totale') and cancelled_at is null) then
    raise exception 'Ce devis a déjà sa facture finale.';
  end if;
  select * into st from public.org_settings where id = 1;
  select coalesce(jsonb_agg(jsonb_build_object('number', number, 'total', total, 'issued_at', issued_at, 'paid_at', paid_at) order by issued_at), '[]'::jsonb),
         coalesce(sum(net), 0), coalesce(sum(vat), 0), coalesce(sum(total), 0)
    into deps, dep_net, dep_vat, dep_total
    from public.invoices where quote_id = q.id and kind = 'acompte' and cancelled_at is null;

  if p_kind = 'acompte' then
    if dep_total <> 0 then raise exception 'Ce devis a déjà sa facture d''acompte.'; end if;
    v_kind := 'acompte';
    v_total := (q.totals ->> 'deposit')::numeric;
    if coalesce(v_total, 0) <= 0 then raise exception 'Pas d''acompte prévu sur ce devis.'; end if;
    v_vat := case when q.vat_mode = 'assujetti' then round(v_total - v_total / (1 + q.vat_rate / 100), 2) else 0 end;
    v_net := v_total - v_vat;
    v_due := public._today();
  elsif p_kind = 'final' then
    v_kind := case when dep_total <> 0 then 'solde' else 'totale' end;
    v_net := (q.totals ->> 'net')::numeric - dep_net;
    v_vat := (q.totals ->> 'vat')::numeric - dep_vat;
    v_total := (q.totals ->> 'total')::numeric - dep_total;
    v_due := public._today() + st.payment_days;
  else
    raise exception 'Type de facture inconnu.';
  end if;

  v_num := public._next_number('F');
  insert into public.invoices (number, quote_id, kind, net, vat, total, due, snapshot, created_by)
  values (v_num, q.id, v_kind, v_net, v_vat, v_total, v_due, jsonb_build_object(
      'org', public._org_public(),
      'client', q.client - 'email' - 'phone',
      'title', q.title, 'event_date', q.event_date, 'event_end', q.event_end, 'event_place', q.event_place,
      'quote_number', q.number, 'accepted_at', q.accepted_at, 'accepted_name', q.accepted_name,
      'lines', public._lines_public((select coalesce(jsonb_agg(l order by o), '[]'::jsonb) from jsonb_array_elements(q.lines) with ordinality as x(l, o)
                where coalesce(l ->> 'optional', 'false') <> 'true' or (l ->> 'included') = 'true')),
      'discount_pct', q.discount_pct, 'discount_label', q.discount_label,
      'vat_mode', q.vat_mode, 'vat_rate', q.vat_rate, 'deposit_pct', q.deposit_pct,
      'totals', public._totals_public(q.totals) - 'options_left',
      'deposits', case when v_kind = 'solde' then deps else '[]'::jsonb end),
    public.my_name(null))
  returning id into iid;
  perform public._quote_refresh(q.id);
  if p_send and coalesce(q.client ->> 'email', '') <> '' then perform public._notify_quote('invoice', q.id, iid); end if;
  return jsonb_build_object('id', iid, 'number', v_num);
end $$;

-- Renvoyer une facture par mail
create or replace function public.invoice_send(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  inv public.invoices%rowtype;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select * into inv from public.invoices where id = p_id;
  if not found then raise exception 'Facture introuvable.'; end if;
  if not exists (select 1 from public.quotes where id = inv.quote_id and coalesce(client ->> 'email', '') <> '') then
    raise exception 'Le devis n''a pas d''email client.';
  end if;
  perform public._notify_quote('invoice', inv.quote_id, p_id);
end $$;

-- Marquer une facture payée (ou revenir dessus)
create or replace function public.invoice_set_paid(p_id uuid, p_paid boolean, p_method text default '', p_date date default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  inv public.invoices%rowtype;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select * into inv from public.invoices where id = p_id for update;
  if not found then raise exception 'Facture introuvable.'; end if;
  if inv.kind = 'avoir' then raise exception 'Un avoir ne se paie pas.'; end if;
  if inv.cancelled_at is not null and p_paid then raise exception 'Cette facture est annulée par un avoir.'; end if;
  if p_date is not null and (p_date > public._today() or p_date < (inv.issued_at at time zone 'Europe/Paris')::date - 400) then
    raise exception 'Date de paiement invalide.';
  end if;
  update public.invoices set
    paid_at = case when p_paid then coalesce((p_date::timestamp + interval '12 hours') at time zone 'Europe/Paris', now()) end,
    pay_method = case when p_paid then left(trim(coalesce(p_method, '')), 40) else '' end
  where id = p_id;
  perform public._quote_refresh(inv.quote_id);
end $$;

-- Annuler une facture : un avoir du même montant, en négatif. La facture d'origine reste (elle ne se supprime jamais).
create or replace function public.invoice_cancel(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  inv public.invoices%rowtype;
  v_num text;
  aid uuid;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Indiquez la raison de l''annulation (elle figure sur l''avoir).'; end if;
  select * into inv from public.invoices where id = p_id for update;
  if not found then raise exception 'Facture introuvable.'; end if;
  if inv.kind = 'avoir' then raise exception 'Un avoir ne s''annule pas.'; end if;
  if inv.cancelled_at is not null then raise exception 'Cette facture est déjà annulée.'; end if;
  if inv.kind = 'acompte' and exists (select 1 from public.invoices where quote_id = inv.quote_id and kind = 'solde' and cancelled_at is null) then
    raise exception 'Annulez d''abord la facture de solde, qui déduit cet acompte.';
  end if;
  v_num := public._next_number('AV');
  insert into public.invoices (number, quote_id, kind, refers_to, net, vat, total, snapshot, created_by)
  values (v_num, inv.quote_id, 'avoir', inv.id, -inv.net, -inv.vat, -inv.total,
    inv.snapshot || jsonb_build_object('org', public._org_public(), 'refers_to_number', inv.number, 'refers_to_kind', inv.kind,
      'refers_to_date', inv.issued_at, 'reason', left(trim(p_reason), 500), 'was_paid', inv.paid_at is not null),
    public.my_name(null))
  returning id into aid;
  update public.invoices set cancelled_at = now() where id = p_id;
  perform public._quote_refresh(inv.quote_id);
  return jsonb_build_object('id', aid, 'number', v_num);
end $$;

-- Ce que le client voit par le lien secret (jamais les coûts, la marge ni les notes internes)
create or replace function public._quote_public_view(q public.quotes) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  inv jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('number', i.number, 'kind', i.kind, 'net', i.net, 'vat', i.vat, 'total', i.total,
      'issued_at', i.issued_at, 'due', i.due, 'paid_at', i.paid_at, 'cancelled_at', i.cancelled_at, 'snapshot', i.snapshot)
      order by i.issued_at), '[]'::jsonb)
    into inv from public.invoices i where i.quote_id = q.id;
  return jsonb_build_object(
    'number', q.number, 'status', q.status, 'revision', q.revision, 'title', q.title, 'event_date', q.event_date,
    'event_place', q.event_place, 'intro', q.intro, 'notes', q.notes, 'rounds_allowed', q.rounds_allowed,
    'event_end', q.event_end, 'event_note', q.event_note, 'deliverables', q.deliverables, 'gift_note', q.gift_note,
    'valid_until', q.valid_until, 'date', coalesce(q.sent_at, q.created_at),
    'client', q.client - 'email' - 'phone',
    'lines', public._lines_public(q.lines),
    'discount_pct', q.discount_pct, 'discount_label', q.discount_label, 'deposit_pct', q.deposit_pct,
    'vat_mode', q.vat_mode, 'vat_rate', q.vat_rate,
    'totals', public._totals_public(q.totals),
    'accepted_at', q.accepted_at, 'accepted_name', q.accepted_name, 'refused_at', q.refused_at,
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('at', m -> 'at', 'text', m ->> 'text') order by o), '[]'::jsonb)
                 from jsonb_array_elements(q.messages) with ordinality as x(m, o) where m ->> 'from' = 'client'),
    'org', coalesce(q.org_snapshot, public._org_public()),
    'invoices', inv
  );
end $$;

-- Où en est la numérotation cette année (écran Réglages)
create or replace function public.doc_numbers() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  y int := extract(year from public._today())::int;
  pre text;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select coalesce(nullif(quote_prefix, ''), 'D') into pre from public.org_settings where id = 1;
  return jsonb_build_object('year', y, 'quote_prefix', pre,
    'next_quote', coalesce((select last from public.doc_counters where kind = pre and year = y), 0) + 1,
    'next_invoice', coalesce((select last from public.doc_counters where kind = 'F' and year = y), 0) + 1);
end $$;

-- Reprendre une numérotation commencée ailleurs (devis et factures déjà émis hors de l'espace).
-- On ne revient jamais en arrière : un numéro déjà donné ne peut pas resservir.
create or replace function public.doc_number_set(p_kind text, p_next int) returns void
language plpgsql security definer set search_path = public as $$
declare
  y int := extract(year from public._today())::int;
  k text;
  cur int;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if p_kind = 'quote' then
    select coalesce(nullif(quote_prefix, ''), 'D') into k from public.org_settings where id = 1;
  elsif p_kind = 'invoice' then
    k := 'F';
  else
    raise exception 'Numérotation inconnue.';
  end if;
  if p_next is null or p_next < 1 or p_next > 9999 then raise exception 'Numéro invalide.'; end if;
  select last into cur from public.doc_counters where kind = k and year = y for update;
  if p_next <= coalesce(cur, 0) then
    raise exception 'Le numéro % est déjà passé (le dernier est le %) : on ne revient pas en arrière.', p_next, cur;
  end if;
  insert into public.doc_counters (kind, year, last) values (k, y, p_next - 1)
    on conflict (kind, year) do update set last = p_next - 1;
end $$;
revoke execute on function public.doc_numbers(), public.doc_number_set(text, int) from public, anon;
grant execute on function public.doc_numbers(), public.doc_number_set(text, int) to authenticated;

-- Le client ouvre son lien (p_track = false : ouverture par l'équipe, non comptée)
create or replace function public.quote_public(p_token text, p_track boolean default true) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes%rowtype;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' then raise exception 'Lien invalide.'; end if;
  select * into q from public.quotes where public_token = p_token and status not in ('draft', 'cancelled') for update;
  if not found then raise exception 'Ce devis n''existe pas, ou n''est plus disponible.'; end if;
  if q.status in ('sent', 'viewed') and q.valid_until < public._today() then
    update public.quotes set status = 'expired' where id = q.id returning * into q;
  end if;
  if coalesce(p_track, true) then
    update public.quotes set
      status = case when status = 'sent' then 'viewed' else status end,
      first_viewed_at = coalesce(first_viewed_at, now()), last_viewed_at = now(), view_count = view_count + 1
    where id = q.id
    returning * into q;
  end if;
  return public._quote_public_view(q);
end $$;

-- p_revision : la révision que le client a sous les yeux (si l'équipe vient de modifier le devis, on refuse)
drop function if exists public.quote_accept(text, text, jsonb);
create or replace function public.quote_accept(p_token text, p_name text, p_options jsonb default '[]'::jsonb, p_revision int default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes%rowtype;
  chosen int[];
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' then raise exception 'Lien invalide.'; end if;
  if length(trim(coalesce(p_name, ''))) < 3 then raise exception 'Écrivez votre prénom et votre nom.'; end if;
  select * into q from public.quotes where public_token = p_token for update;
  if not found or q.status in ('draft', 'cancelled') then raise exception 'Ce devis n''existe pas, ou n''est plus disponible.'; end if;
  if q.status in ('accepted', 'invoiced', 'paid') then raise exception 'Ce devis est déjà accepté.'; end if;
  if q.status = 'refused' then raise exception 'Ce devis a été refusé : demandez-en un nouveau à l''équipe.'; end if;
  if q.status = 'expired' or q.valid_until < public._today() then raise exception 'Ce devis n''est plus valable : demandez à l''équipe de le prolonger.'; end if;
  if p_revision is not null and p_revision <> q.revision then
    raise exception 'Ce devis vient d''être modifié : rechargez la page et relisez-le avant d''accepter.';
  end if;
  begin
    select coalesce(array_agg(distinct x::int), '{}') into chosen
      from jsonb_array_elements_text(case when jsonb_typeof(p_options) = 'array' then p_options else '[]'::jsonb end) x;
  exception when others then
    raise exception 'Options illisibles.';
  end;
  perform public._quote_accept(q.id, p_name, chosen, 'lien');
  perform public._notify_quote('quote_accepted', q.id);
  return public._quote_public_view((select x from public.quotes x where x.id = q.id));
end $$;

create or replace function public.quote_refuse(p_token text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes%rowtype;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' then raise exception 'Lien invalide.'; end if;
  select * into q from public.quotes where public_token = p_token for update;
  if not found or q.status not in ('sent', 'viewed', 'expired') then raise exception 'Ce devis ne peut pas être refusé.'; end if;
  update public.quotes set status = 'refused', refused_at = now(), refused_reason = left(trim(coalesce(p_reason, '')), 1000), updated_at = now()
  where id = q.id returning * into q;
  perform public._notify_quote('quote_refused', q.id);
  return public._quote_public_view(q);
end $$;

-- Le client demande une modification depuis la page du devis (l'équipe reçoit un mail)
create or replace function public.quote_message(p_token text, p_text text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes%rowtype;
  t text := left(trim(coalesce(p_text, '')), 2000);
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' then raise exception 'Lien invalide.'; end if;
  if length(t) < 3 then raise exception 'Écrivez votre demande.'; end if;
  select * into q from public.quotes where public_token = p_token for update;
  if not found or q.status not in ('sent', 'viewed', 'expired') then
    raise exception 'Ce devis ne reçoit plus de demandes : écrivez-nous directement par mail.';
  end if;
  if (select count(*) from jsonb_array_elements(q.messages) m where m ->> 'from' = 'client') >= 20 then
    raise exception 'Beaucoup de messages sur ce devis : écrivez-nous directement par mail.';
  end if;
  if exists (select 1 from jsonb_array_elements(q.messages) m where m ->> 'from' = 'client' and (m ->> 'at')::timestamptz > now() - interval '1 minute') then
    raise exception 'Message déjà envoyé : patientez une minute avant d''en envoyer un autre.';
  end if;
  update public.quotes set messages = messages || jsonb_build_array(jsonb_build_object('at', now(), 'from', 'client', 'text', t)), updated_at = now()
    where id = q.id;
  perform public._notify_quote('quote_message', q.id);
  return jsonb_build_object('ok', true);
end $$;

-- L'équipe relance le client (un mail avec son message et le lien du devis)
create or replace function public.quote_remind(p_id uuid, p_text text) returns void
language plpgsql security definer set search_path = public as $$
declare
  q public.quotes%rowtype;
  t text := left(trim(coalesce(p_text, '')), 3000);
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  select * into q from public.quotes where id = p_id for update;
  if not found then raise exception 'Devis introuvable.'; end if;
  if q.status not in ('sent', 'viewed') then raise exception 'On ne relance qu''un devis envoyé, en attente de réponse.'; end if;
  if coalesce(q.client ->> 'email', '') = '' then raise exception 'Le devis n''a pas d''email client.'; end if;
  if q.valid_until < public._today() then raise exception 'Le devis a expiré : prolongez-le avant de relancer.'; end if;
  if length(t) < 3 then raise exception 'Écrivez le message de relance.'; end if;
  update public.quotes set reminded_at = now(), updated_at = now(),
    messages = messages || jsonb_build_array(jsonb_build_object('at', now(), 'from', 'team', 'by', public.my_name(null), 'text', t))
  where id = p_id;
  perform public._notify_quote('quote_remind', p_id);
end $$;

-- Chaque matin : les devis périmés passent « expirés », et l'équipe reçoit la liste de ce qu'il faut relancer
-- (devis sans réponse depuis 7 jours, factures en retard). Une fois par semaine au plus pour chaque document.
create or replace function public.quotes_daily() returns int
language plpgsql security definer set search_path = public, extensions as $$
declare
  rows_q text := '';
  rows_f text := '';
  n int := 0;
  r record;
  c jsonb := public._mail_conf();
begin
  update public.quotes set status = 'expired' where status in ('sent', 'viewed') and valid_until < public._today();
  for r in select * from public.quotes
    where status in ('sent', 'viewed') and sent_at < now() - interval '7 days' and (reminded_at is null or reminded_at < now() - interval '7 days')
    order by sent_at loop
    n := n + 1;
    rows_q := rows_q || '<li><b>' || r.number || '</b> &middot; ' || public._esc(coalesce(nullif(r.client ->> 'org', ''), r.client ->> 'name', ''))
      || ' &middot; ' || public._esc(r.title) || ' &middot; ' || public._eur((r.totals ->> 'total')::numeric)
      || ' &middot; envoyé le ' || to_char(r.sent_at at time zone 'Europe/Paris', 'DD/MM')
      || case when r.view_count > 0 then ', ouvert ' || r.view_count || ' fois' else ', jamais ouvert' end || '</li>';
    update public.quotes set reminded_at = now() where id = r.id;
  end loop;
  for r in select i.*, q.client, q.title from public.invoices i join public.quotes q on q.id = i.quote_id
    where i.kind <> 'avoir' and i.cancelled_at is null and i.paid_at is null and i.due < public._today()
      and (i.reminded_at is null or i.reminded_at < now() - interval '7 days')
    order by i.due loop
    n := n + 1;
    rows_f := rows_f || '<li><b>' || r.number || '</b> &middot; ' || public._esc(coalesce(nullif(r.client ->> 'org', ''), r.client ->> 'name', ''))
      || ' &middot; ' || public._eur(r.total) || ' &middot; échue le ' || to_char(r.due, 'DD/MM') || '</li>';
    update public.invoices set reminded_at = now() where id = r.id;
  end loop;
  if n > 0 then
    perform public._send_mails('quote_reminders', null,
      jsonb_build_array(jsonb_build_object('email', coalesce(nullif(c ->> 'team_inbox', ''), (select email from public.org_settings where id = 1)), 'name', 'BORDZZ')),
      'À relancer : ' || n || case when n > 1 then ' documents' else ' document' end, 'Devis et factures', 'À relancer',
      case when rows_q <> '' then public._p('<b>Devis sans réponse depuis plus de 7 jours&nbsp;:</b>') || '<ul style="margin:0 0 14px;padding-left:18px;">' || rows_q || '</ul>' else '' end
        || case when rows_f <> '' then public._p('<b>Factures en retard de paiement&nbsp;:</b>') || '<ul style="margin:0 0 14px;padding-left:18px;">' || rows_f || '</ul>' else '' end,
      'Ouvrir les devis', 'https://bordzz.fr/espace/?devis', 'BORDZZ &middot; espace équipe<br>Rappel automatique, une fois par semaine au plus pour chaque document.');
  end if;
  return n;
end $$;

revoke execute on function public._today(), public._eur(numeric), public._clean_lines(jsonb), public._next_number(text), public._org_public(),
  public._quote_content(public.quotes), public._notify_quote(text, uuid, uuid), public._quote_refresh(uuid),
  public._quote_accept(uuid, text, int[], text), public._quote_public_view(public.quotes), public.quotes_daily(),
  public._lines_public(jsonb), public._totals_public(jsonb)
  from public, anon, authenticated;
revoke execute on function public.quote_remind(uuid, text) from public, anon;
grant execute on function public.quote_remind(uuid, text) to authenticated;
revoke execute on function public.quote_message(text, text) from public;
grant execute on function public.quote_message(text, text) to anon, authenticated;
revoke execute on function public.quote_save(jsonb), public.quote_send(uuid), public.quote_mark_sent(uuid), public.quote_duplicate(uuid),
  public.quote_mark_accepted(uuid, text), public.quote_set_status(uuid, text), public.invoice_create(uuid, text, boolean),
  public.invoice_send(uuid), public.invoice_set_paid(uuid, boolean, text, date), public.invoice_cancel(uuid, text),
  public._quote_totals(jsonb, numeric, text, numeric, numeric, numeric)
  from public, anon;
grant execute on function public.quote_save(jsonb), public.quote_send(uuid), public.quote_mark_sent(uuid), public.quote_duplicate(uuid),
  public.quote_mark_accepted(uuid, text), public.quote_set_status(uuid, text), public.invoice_create(uuid, text, boolean),
  public.invoice_send(uuid), public.invoice_set_paid(uuid, boolean, text, date), public.invoice_cancel(uuid, text),
  public._quote_totals(jsonb, numeric, text, numeric, numeric, numeric)
  to authenticated;
-- Le lien secret du client : lire, accepter, refuser (sans compte)
revoke execute on function public.quote_public(text, boolean), public.quote_accept(text, text, jsonb, int), public.quote_refuse(text, text) from public;
grant execute on function public.quote_public(text, boolean), public.quote_accept(text, text, jsonb, int), public.quote_refuse(text, text)
  to anon, authenticated;

do $$
begin
  perform cron.schedule('bordzz-devis', '0 7 * * *', $job$select public.quotes_daily()$job$);
exception when others then
  raise notice 'Rappel quotidien des devis non programmé (%) : l''écran Devis montre quand même ce qu''il faut relancer.', sqlerrm;
end $$;

-- --------------------------------------------------------------------------
-- Statistiques du site : la page « Statistiques » de l'espace équipe lit les
-- chiffres de GoatCounter avec une clé de lecture rangée dans le coffre
-- (Vault) sous le nom goatcounter_api_key (GoatCounter → votre nom → API).
-- --------------------------------------------------------------------------
create or replace function public._gc_get(p_path text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  k text;
  r record;
begin
  if p_path !~ '^/stats/[a-z]+\?[A-Za-z0-9=&:_.-]+$' then raise exception 'Demande de statistiques invalide.'; end if;
  select decrypted_secret into k from vault.decrypted_secrets where name = 'goatcounter_api_key' limit 1;
  if k is null then raise exception 'La clé GoatCounter n''est pas dans le coffre (goatcounter_api_key).'; end if;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '20');
  select * into r from extensions.http((
    'GET', 'https://bordzz.goatcounter.com/api/v0' || p_path,
    array[extensions.http_header('Authorization', 'Bearer ' || trim(k)), extensions.http_header('Accept', 'application/json')],
    null, null
  )::extensions.http_request);
  if r.status in (401, 403) then
    raise exception 'GoatCounter refuse la clé (goatcounter_api_key) : vérifiez qu''elle a le droit de lire les statistiques.';
  end if;
  if r.status is null or r.status not between 200 and 299 then
    raise exception 'GoatCounter a répondu % : %', r.status, left(coalesce(r.content, ''), 200);
  end if;
  return r.content::jsonb;
end $$;

-- Les chiffres d'une période (7 à 400 jours) : pages et évènements, sources, appareils
create or replace function public.site_stats(p_days int default 30) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  d int := least(greatest(coalesce(p_days, 30), 1), 400);
  q text;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  q := '?start=' || to_char((now() - make_interval(days => d)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24":00:00Z"')
    || '&end=' || to_char((now() + interval '1 hour') at time zone 'UTC', 'YYYY-MM-DD"T"HH24":00:00Z"');
  return jsonb_build_object(
    'days', d,
    'hits', public._gc_get('/stats/hits' || q || '&limit=100'),
    'refs', public._gc_get('/stats/toprefs' || q || '&limit=12'),
    'sizes', public._gc_get('/stats/sizes' || q || '&limit=8')
  );
end $$;

revoke execute on function public._gc_get(text) from public, anon, authenticated;
revoke execute on function public.site_stats(int) from public, anon;
grant execute on function public.site_stats(int) to authenticated;

-- --------------------------------------------------------------------------
-- Portfolio du site : dépôt temporaire des fichiers (vidéos, vignettes,
-- aperçus) le temps que la fonction « portfolio » les envoie sur GitHub, puis
-- les efface. Réservé à l'équipe. 25 Mo par fichier au plus.
-- --------------------------------------------------------------------------
do $$
begin
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('portfolio-inbox', 'portfolio-inbox', false, 26214400, array['video/mp4', 'image/jpeg'])
    on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
  execute 'drop policy if exists portfolio_inbox_insert on storage.objects';
  execute 'create policy portfolio_inbox_insert on storage.objects for insert to authenticated with check (bucket_id = ''portfolio-inbox'' and public.is_team())';
  execute 'drop policy if exists portfolio_inbox_select on storage.objects';
  execute 'create policy portfolio_inbox_select on storage.objects for select to authenticated using (bucket_id = ''portfolio-inbox'' and public.is_team())';
  execute 'drop policy if exists portfolio_inbox_update on storage.objects';
  execute 'create policy portfolio_inbox_update on storage.objects for update to authenticated using (bucket_id = ''portfolio-inbox'' and public.is_team()) with check (bucket_id = ''portfolio-inbox'' and public.is_team())';
  execute 'drop policy if exists portfolio_inbox_delete on storage.objects';
  execute 'create policy portfolio_inbox_delete on storage.objects for delete to authenticated using (bucket_id = ''portfolio-inbox'' and public.is_team())';
exception when others then
  raise notice 'Stockage du portfolio non créé (%) : l''ajout de projets au portfolio ne marchera pas.', sqlerrm;
end $$;

-- --------------------------------------------------------------------------
-- Photos des versions (projets clients) : stockage privé, un dossier par projet
-- (<id du projet>/<uuid>.jpg). L'équipe dépose et efface ; les personnes invitées
-- sur le projet peuvent seulement les voir (par des liens signés, valables quelques heures).
-- --------------------------------------------------------------------------
do $$
begin
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('review-photos', 'review-photos', false, 10485760, array['image/jpeg'])
    on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
  execute 'drop policy if exists review_photos_insert on storage.objects';
  execute 'create policy review_photos_insert on storage.objects for insert to authenticated with check (bucket_id = ''review-photos'' and public.is_team())';
  execute 'drop policy if exists review_photos_select on storage.objects';
  execute 'create policy review_photos_select on storage.objects for select to authenticated using (bucket_id = ''review-photos'' and (public.is_team() or (case when (storage.foldername(name))[1] ~ ''^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'' then public.is_member(((storage.foldername(name))[1])::uuid) else false end)))';
  execute 'drop policy if exists review_photos_update on storage.objects';
  execute 'create policy review_photos_update on storage.objects for update to authenticated using (bucket_id = ''review-photos'' and public.is_team()) with check (bucket_id = ''review-photos'' and public.is_team())';
  execute 'drop policy if exists review_photos_delete on storage.objects';
  execute 'create policy review_photos_delete on storage.objects for delete to authenticated using (bucket_id = ''review-photos'' and public.is_team())';
exception when others then
  raise notice 'Stockage des photos non créé (%) : les versions en photos ne marcheront pas.', sqlerrm;
end $$;

-- --------------------------------------------------------------------------
-- Rester éveillé : sur le plan gratuit, Supabase met en pause un projet sans
-- activité pendant 7 jours. Une petite écriture par jour l'en empêche :
--   - une tâche planifiée dans la base (pg_cron), chaque jour à 5h17 (UTC) ;
--   - et, en secours, une tâche GitHub (.github/workflows/supabase-veille.yml)
--     qui appelle ping() chaque jour.
-- --------------------------------------------------------------------------
create table if not exists public.heartbeat (
  id int primary key default 1 check (id = 1),
  at timestamptz not null default now(),
  source text not null default ''
);
alter table public.heartbeat enable row level security;
revoke all on public.heartbeat from anon, authenticated;

create or replace function public.ping(p_source text default 'web') returns timestamptz
language sql security definer set search_path = public as $$
  insert into public.heartbeat (id, at, source) values (1, now(), left(coalesce(p_source, ''), 40))
  on conflict (id) do update set at = now(), source = excluded.source
    where public.heartbeat.at < now() - interval '10 minutes'
  returning at
$$;
revoke execute on function public.ping(text) from public;
grant execute on function public.ping(text) to anon, authenticated;

do $$
begin
  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    begin
      create extension if not exists pg_cron;
    exception when others then
      raise notice 'pg_cron indisponible (%), la tâche GitHub suffit.', sqlerrm;
    end;
  end;
  begin
    perform cron.schedule('bordzz-veille', '17 5 * * *', $job$select public.ping('pg_cron')$job$);
  exception when others then
    raise notice 'Tâche pg_cron non créée (%), la tâche GitHub suffit.', sqlerrm;
  end;
end $$;

-- --------------------------------------------------------------------------
-- Temps réel : l'écran se met à jour quand l'autre côté agit
-- --------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['comments', 'replies', 'rounds', 'versions'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- --------------------------------------------------------------------------
-- BILAN D'ACTIVITÉ (équipe) : l'écran espace/?bilan calcule tout à partir des
-- devis, factures et projets. Ici : les prestations faites avant l'outil (ou
-- en dehors), les textes du bilan, et les visites du site entre deux dates.
-- --------------------------------------------------------------------------
create table if not exists public.activity_entries (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  client text not null default '' check (length(client) <= 200),
  title text not null default '' check (length(title) <= 200),
  place text not null default '' check (length(place) <= 200),
  amount numeric(12, 2) not null default 0 check (amount between 0 and 10000000),
  offered numeric(12, 2) not null default 0 check (offered between 0 and 10000000),
  hours numeric(8, 2) not null default 0 check (hours between 0 and 100000),
  paid boolean not null default true,
  note text not null default '' check (length(note) <= 1000),
  created_by text not null default '',
  created_at timestamptz not null default now(),
  check (length(client) + length(title) > 0)
);
alter table public.activity_entries enable row level security;
revoke all on public.activity_entries from anon, authenticated;
grant select, insert, update, delete on public.activity_entries to authenticated;
drop policy if exists activity_entries_team on public.activity_entries;
create policy activity_entries_team on public.activity_entries for all to authenticated using (public.is_team()) with check (public.is_team());

-- Les textes du bilan (faits marquants, perspectives), un jeu par période « AAAA-MM-JJ_AAAA-MM-JJ »
create table if not exists public.activity_notes (
  period text primary key check (period ~ '^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$'),
  highlights text not null default '' check (length(highlights) <= 6000),
  outlook text not null default '' check (length(outlook) <= 6000),
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);
alter table public.activity_notes enable row level security;
revoke all on public.activity_notes from anon, authenticated;
grant select, insert, update, delete on public.activity_notes to authenticated;
drop policy if exists activity_notes_team on public.activity_notes;
create policy activity_notes_team on public.activity_notes for all to authenticated using (public.is_team()) with check (public.is_team());

-- Les visites du site entre deux dates (incluses), pour le bilan
create or replace function public.site_stats_range(p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  q text;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Période invalide.'; end if;
  if p_to - p_from > 800 then raise exception 'Période trop longue (deux ans au plus).'; end if;
  q := '?start=' || to_char(p_from, 'YYYY-MM-DD') || 'T00:00:00Z'
    || '&end=' || to_char(least(p_to + 1, (now() at time zone 'UTC')::date + 1), 'YYYY-MM-DD') || 'T00:00:00Z';
  return jsonb_build_object(
    'from', p_from, 'to', p_to,
    'hits', public._gc_get('/stats/hits' || q || '&limit=100'),
    'refs', public._gc_get('/stats/toprefs' || q || '&limit=12')
  );
end $$;
revoke execute on function public.site_stats_range(date, date) from public, anon;
grant execute on function public.site_stats_range(date, date) to authenticated;

-- --------------------------------------------------------------------------
-- DEMANDES DE DEVIS DU SITE : le formulaire « Contact » de bordzz.fr (sans
-- compte). La demande est gardée ici et part par mail à la boîte de l'équipe.
-- Aucun mail n'est envoyé à l'adresse tapée (sinon le formulaire pourrait
-- servir à écrire à n'importe qui). Garde-fous : 3 demandes par heure et par
-- adresse IP, 40 par jour en tout, et un champ piège invisible pour les robots.
-- --------------------------------------------------------------------------
create table if not exists public.contact_requests (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  name text not null check (length(name) between 2 and 120),
  email text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 200),
  kind text not null default '' check (length(kind) <= 40),
  event_date text not null default '' check (length(event_date) <= 100),
  place text not null default '' check (length(place) <= 150),
  message text not null check (length(message) between 10 and 4000),
  lang text not null default 'fr' check (lang in ('fr', 'en')),
  ip text,
  agent text
);
create index if not exists contact_requests_at on public.contact_requests (at desc);
alter table public.contact_requests enable row level security;
revoke all on public.contact_requests from anon, authenticated;
grant select, delete on public.contact_requests to authenticated;
drop policy if exists contact_requests_team on public.contact_requests;
create policy contact_requests_team on public.contact_requests for select to authenticated using (public.is_team());
drop policy if exists contact_requests_team_delete on public.contact_requests;
create policy contact_requests_team_delete on public.contact_requests for delete to authenticated using (public.is_team());
-- « Traitée » : l'équipe coche une demande une fois qu'elle a répondu (page « Demandes du site » de l'espace)
alter table public.contact_requests add column if not exists handled_at timestamptz;
alter table public.contact_requests add column if not exists handled_by text check (handled_by is null or length(handled_by) <= 120);
grant update (handled_at, handled_by) on public.contact_requests to authenticated;
drop policy if exists contact_requests_team_update on public.contact_requests;
create policy contact_requests_team_update on public.contact_requests for update to authenticated using (public.is_team()) with check (public.is_team());

-- ==========================================================================
-- Tâches de l'équipe (tableau façon Trello dans l'espace : ?taches)
-- Colonnes : idées, à faire, en cours, fait. Une carte peut être confiée à
-- quelqu'un de l'équipe, avoir une échéance, une étiquette, et pointer vers
-- un projet ou un devis. Jamais visible des clients.
-- ==========================================================================
create table if not exists public.team_tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(title) between 1 and 200),
  notes text not null default '' check (length(notes) <= 4000),
  status text not null default 'todo' check (status in ('idea', 'todo', 'doing', 'done')),
  position double precision not null default 0,
  assignee text check (assignee is null or length(assignee) <= 120),
  due date,
  label text not null default '' check (label in ('', 'tournage', 'montage', 'admin', 'com', 'materiel')),
  project_id uuid references public.projects(id) on delete set null,
  quote_id uuid references public.quotes(id) on delete set null,
  created_by text not null default '' check (length(created_by) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists team_tasks_board on public.team_tasks (status, position);
alter table public.team_tasks enable row level security;
revoke all on public.team_tasks from anon, authenticated;
grant select, insert, update, delete on public.team_tasks to authenticated;
drop policy if exists team_tasks_team on public.team_tasks;
create policy team_tasks_team on public.team_tasks for all to authenticated using (public.is_team()) with check (public.is_team());

-- ==========================================================================
-- Calendrier de l'équipe (espace : ?calendrier)
-- Un événement dure un ou plusieurs jours, toute la journée (heures vides) ou
-- sur un créneau. « people » : qui est concerné (vide = toute l'équipe).
-- Répétition : chaque semaine, toutes les 2 semaines, chaque mois, chaque
-- année, jusqu'à une date (ou sans fin) ; « skip_days » : les jours retirés
-- d'une série. Le calendrier affiche aussi, sans les copier ici, les
-- échéances des tâches, les dates des devis, les échéances des factures.
-- Jamais visible des clients.
-- ==========================================================================
create table if not exists public.team_events (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(title) between 1 and 200),
  kind text not null default 'autre' check (kind in ('tournage', 'montage', 'rdv', 'livraison', 'indispo', 'autre')),
  start_day date not null,
  end_day date not null,
  start_time time,
  end_time time,
  place text not null default '' check (length(place) <= 200),
  notes text not null default '' check (length(notes) <= 4000),
  people text[] not null default '{}' check (cardinality(people) <= 20),
  repeat text not null default '' check (repeat in ('', 'week', '2weeks', 'month', 'year')),
  repeat_until date,
  skip_days date[] not null default '{}' check (cardinality(skip_days) <= 400),
  project_id uuid references public.projects(id) on delete set null,
  quote_id uuid references public.quotes(id) on delete set null,
  created_by text not null default '' check (length(created_by) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_day >= start_day and end_day - start_day <= 366),
  check ((start_time is null) = (end_time is null)),
  check (start_time is null or end_day > start_day or end_time > start_time),
  check (repeat_until is null or repeat_until >= start_day)
);
create index if not exists team_events_days on public.team_events (start_day, end_day);
alter table public.team_events enable row level security;
revoke all on public.team_events from anon, authenticated;
grant select, insert, update, delete on public.team_events to authenticated;
drop policy if exists team_events_team on public.team_events;
create policy team_events_team on public.team_events for all to authenticated using (public.is_team()) with check (public.is_team());

create or replace function public.contact_request(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c jsonb := public._mail_conf();
  h jsonb;
  v_ip text;
  r public.contact_requests%rowtype;
  en boolean := coalesce(p ->> 'lang', 'fr') = 'en';
  kinds text[] := array['aftermovie', 'clip', 'festival', 'concert', 'sport', 'autre'];
  labels jsonb := '{"aftermovie":"Aftermovie","clip":"Clip","festival":"Festival","concert":"Concert","sport":"Sport","autre":"Autre"}';
begin
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'Demande illisible.'; end if;
  -- Le champ piège : invisible pour une personne, rempli par les robots. On fait comme si tout allait bien.
  if coalesce(trim(p ->> 'website'), '') <> '' then return jsonb_build_object('ok', true); end if;
  r.name := left(trim(regexp_replace(coalesce(p ->> 'name', ''), '\s+', ' ', 'g')), 120);
  r.email := lower(left(trim(coalesce(p ->> 'email', '')), 200));
  r.kind := lower(left(trim(coalesce(p ->> 'kind', '')), 40));
  r.event_date := left(trim(coalesce(p ->> 'date', '')), 100);
  r.place := left(trim(coalesce(p ->> 'place', '')), 150);
  r.message := left(trim(coalesce(p ->> 'message', '')), 4000);
  r.lang := case when en then 'en' else 'fr' end;
  if length(r.name) < 2 then
    raise exception '%', case when en then 'Please enter your name.' else 'Indiquez votre nom.' end;
  end if;
  -- Caractères simples seulement : « a@b.fr?bcc=… » ajouterait un destinataire caché à la réponse de l'équipe
  if r.email !~ '^[[:alnum:]._''+-]+@[[:alnum:].-]+\.[[:alnum:]-]{2,}$' then
    raise exception '%', case when en then 'This email address doesn''t look right.' else 'Cette adresse mail n''a pas l''air valide.' end;
  end if;
  if length(r.message) < 10 then
    raise exception '%', case when en then 'Tell us a little about your project (a few words are enough).' else 'Dites-nous en un peu plus sur votre projet (quelques mots suffisent).' end;
  end if;
  if r.kind <> '' and not (r.kind = any (kinds)) then r.kind := 'autre'; end if;
  begin
    h := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then h := null;
  end;
  v_ip := public._client_ip(h);
  -- Les demandes passent une par une : des envois simultanés ne contournent pas les limites
  perform pg_advisory_xact_lock(hashtext('bordzz-contact'));
  r.ip := v_ip;
  r.agent := left(coalesce(h ->> 'user-agent', ''), 300);
  if v_ip is not null and (select count(*) from public.contact_requests where ip = v_ip and at > now() - interval '1 hour') >= 3 then
    raise exception '%', case when en then 'Several requests already sent: please email us directly.' else 'Plusieurs demandes déjà envoyées : écrivez-nous directement par mail.' end;
  end if;
  if (select count(*) from public.contact_requests where at > now() - interval '1 day') >= 40 then
    raise exception '%', case when en then 'The form is unavailable right now: please email us directly.' else 'Le formulaire est indisponible pour le moment : écrivez-nous directement par mail.' end;
  end if;
  insert into public.contact_requests (name, email, kind, event_date, place, message, lang, ip, agent)
    values (r.name, r.email, r.kind, r.event_date, r.place, r.message, r.lang, r.ip, r.agent)
    returning * into r;
  perform public._send_mails('contact_request', null,
    jsonb_build_array(jsonb_build_object('email', coalesce(nullif(c ->> 'team_inbox', ''), (select email from public.org_settings where id = 1)), 'name', 'BORDZZ')),
    'Demande de devis · ' || r.name || case when r.kind <> '' then ' · ' || (labels ->> r.kind) else '' end,
    'Demande depuis le site' || case when en then ' (en anglais)' else '' end,
    public._esc(r.name),
    public._p('<b>' || public._esc(r.name) || '</b> (' || public._esc(r.email) || ') a rempli le formulaire du site.')
      || public._p(
           case when r.kind <> '' then '<b>Type&nbsp;:</b> ' || (labels ->> r.kind) || '<br>' else '' end
        || case when r.event_date <> '' then '<b>Date&nbsp;:</b> ' || public._esc(r.event_date) || '<br>' else '' end
        || case when r.place <> '' then '<b>Lieu&nbsp;:</b> ' || public._esc(r.place) || '<br>' else '' end
        || '<b>Reçue le&nbsp;:</b> ' || public._fr_date(r.at))
      || public._alert(replace(public._esc(r.message), E'\n', '<br>'))
      || public._p('Répondez-lui avec le bouton ci-dessous (ou en écrivant à ' || public._esc(r.email) || '), puis préparez le devis dans l''espace&nbsp;: bordzz.fr/espace/?devis'),
    'Répondre à ' || public._esc(r.name),
    'mailto:' || r.email || '?subject=' || replace(replace('BORDZZ · votre demande', ' ', '%20'), '·', '%C2%B7'),
    'BORDZZ &middot; formulaire de bordzz.fr<br>La demande est aussi gardée dans la base (table contact_requests).');
  return jsonb_build_object('ok', true);
end $$;
revoke execute on function public.contact_request(jsonb) from public;
grant execute on function public.contact_request(jsonb) to anon, authenticated;

-- --------------------------------------------------------------------------
-- DONNÉES PERSONNELLES : on ne garde pas ce qui ne sert plus (chaque nuit)
--   - adresse IP et navigateur des demandes du site : 30 jours (la demande reste) ;
--   - contenu des mails envoyés : 180 jours (la ligne du journal reste, sans le bouton « Renvoyer ») ;
--   - essais de code ratés : 2 jours.
-- La preuve d'accord d'un devis (nom, date, adresse IP) est gardée avec le devis.
-- --------------------------------------------------------------------------
create or replace function public.privacy_daily() returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.contact_requests set ip = null, agent = null where at < now() - interval '30 days' and (ip is not null or agent is not null);
  update public.mail_log set payload = null where at < now() - interval '180 days' and payload is not null;
  delete from public.code_attempts where at < now() - interval '2 days';
end $$;

do $$
begin
  perform cron.schedule('bordzz-menage', '23 3 * * *', $job$select public.privacy_daily()$job$);
exception when others then
  raise notice 'Ménage quotidien non programmé (%).', sqlerrm;
end $$;

-- --------------------------------------------------------------------------
-- VERROUILLAGE FINAL (à garder en dernier). Deux listes disent qui peut appeler quoi ; tout le reste est fermé,
-- y compris une fonction oubliée ou restée d'une ancienne version de ce fichier.
-- Nouvelle fonction appelée par le site ? L'ajouter ici, sinon elle répondra « permission denied ».
-- --------------------------------------------------------------------------
do $$
declare
  -- Sans compte : le lien secret d'un devis, le formulaire du site, la veille
  open_anon text[] := array['quote_public', 'quote_accept', 'quote_refuse', 'quote_message', 'contact_request', 'ping'];
  -- Avec un compte : chaque fonction vérifie elle-même l'équipe (is_team) ou l'invitation (is_member)
  open_auth text[] := array['me', 'is_team', 'is_member', 'team_status', 'latest_version', 'rounds_used', 'my_draft_count', 'client_can_comment',
    'send_round', 'approve_version', 'create_project', 'set_project_code', 'add_version', 'add_version_media', 'cancel_round', 'cancel_approval', 'set_delivery',
    'mail_log_recent', 'resend_mail', 'bunny_upload_start', 'bunny_video_status', 'bunny_upload_cancel',
    'quote_save', 'quote_send', 'quote_mark_sent', 'quote_duplicate', 'quote_mark_accepted', 'quote_set_status', 'quote_remind',
    'invoice_create', 'invoice_send', 'invoice_set_paid', 'invoice_cancel', 'doc_numbers', 'doc_number_set',
    'site_stats', 'site_stats_range'];
  f record;
  sp text;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname::text as name, p.proconfig as conf
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and pg_get_userbyid(p.proowner) = current_user
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
    if f.name = any (open_anon) then execute format('grant execute on function %s to anon, authenticated', f.sig); end if;
    if f.name = any (open_auth) then execute format('grant execute on function %s to authenticated', f.sig); end if;
    -- Chaque fonction cherche ses noms toujours au même endroit, les objets temporaires en dernier
    select substr(c, 13) into sp from unnest(f.conf) c where c like 'search_path=%';
    if coalesce(sp, '') !~ 'pg_temp' then
      execute format('alter function %s set search_path = %s', f.sig, coalesce(nullif(nullif(sp, ''), '""'), 'public, extensions') || ', pg_temp');
    end if;
  end loop;
end $$;

-- Ce qui sera créé plus tard est fermé tant qu'on ne l'ouvre pas
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
alter default privileges revoke execute on functions from public;
do $$
begin
  revoke create on schema public from public, anon, authenticated;
exception when others then
  raise notice 'Création dans le schéma public : droits inchangés (%).', sqlerrm;
end $$;

-- --------------------------------------------------------------------------
-- À FAIRE UNE FOIS : ajouter l'équipe BORDZZ (remplacer par les vrais emails)
-- --------------------------------------------------------------------------
-- insert into public.team (email, name) values
--   ('alex@exemple.fr', 'Alex'),
--   ('alan@exemple.fr', 'Alan'),
--   ('mathys@exemple.fr', 'Mathys'),
--   ('mael@exemple.fr', 'Maël')
-- on conflict (email) do update set name = excluded.name;
