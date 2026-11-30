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
create or replace function public._security_conf() returns jsonb
language sql immutable as $$
  select jsonb_build_object('team_mfa', true)
$$;

create or replace function public.is_team() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.team where email = public.me())
    and (not coalesce((public._security_conf() ->> 'team_mfa')::boolean, true)
         or coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2')
$$;

-- Pour l'écran de connexion : fait-on partie de l'équipe, et le code de l'appli est-il encore à valider ?
create or replace function public.team_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'team', exists (select 1 from public.team where email = public.me()),
    'name', (select name from public.team where email = public.me()),
    'mfa_required', coalesce((public._security_conf() ->> 'team_mfa')::boolean, true),
    'aal', coalesce(auth.jwt() ->> 'aal', 'aal1')
  )
$$;

create or replace function public.is_member(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.project_members where project_id = p and email = public.me())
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
begin
  select count(*) into fails from public.code_attempts
    where project_id = p and email = public.me() and at > now() - interval '15 minutes';
  if fails >= 5 then
    return 'Trop d''essais : réessayez dans quelques minutes.';
  end if;
  select code_hash into h from public.projects where id = p;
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

-- Le client valide la version en cours
create or replace function public.approve_version(p uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  err text;
  v int;
begin
  if not public.is_member(p) then
    return jsonb_build_object('ok', false, 'error', 'Vous n''avez pas accès à ce projet.');
  end if;
  if exists (select 1 from public.projects where id = p and approved_version is not null) then
    return jsonb_build_object('ok', false, 'error', 'Ce projet est déjà validé.');
  end if;
  err := public._check_code(p, p_code);
  if err is not null then
    return jsonb_build_object('ok', false, 'error', err);
  end if;
  v := public.latest_version(p);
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

-- L'équipe crée un projet (avec son code, et les emails du client invités)
create or replace function public.create_project(p_title text, p_client text, p_rounds int, p_code text, p_members jsonb)
returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  pid uuid;
  m jsonb;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if length(coalesce(trim(p_code), '')) < 4 then raise exception 'Le code du projet doit faire au moins 4 caractères.'; end if;
  insert into public.projects (title, client_name, rounds_allowed, code_hash)
    values (trim(p_title), trim(p_client), coalesce(p_rounds, 3), extensions.crypt(trim(p_code), extensions.gen_salt('bf')))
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

-- L'équipe change le code d'un projet
create or replace function public.set_project_code(p uuid, p_code text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if length(coalesce(trim(p_code), '')) < 4 then raise exception 'Le code du projet doit faire au moins 4 caractères.'; end if;
  update public.projects set code_hash = extensions.crypt(trim(p_code), extensions.gen_salt('bf')) where id = p;
  delete from public.code_attempts where project_id = p;
end $$;

-- L'équipe met en ligne une nouvelle version (numérotée automatiquement)
create or replace function public.add_version(p uuid, p_video text, p_note text) returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
begin
  if not public.is_team() then raise exception 'Réservé à l''équipe BORDZZ.'; end if;
  if coalesce(trim(p_video), '') = '' then raise exception 'Il manque la vidéo.'; end if;
  perform 1 from public.projects where id = p for update;
  n := public.latest_version(p) + 1;
  insert into public.versions (project_id, n, note, video) values (p, n, coalesce(trim(p_note), ''), trim(p_video));
  update public.projects set approved_version = null, approved_at = null, approved_by_email = null, approved_by_name = null,
    delivery_url = null, delivered_at = null where id = p;
  perform public._notify('version', p, jsonb_build_object('n', n, 'note', coalesce(trim(p_note), '')));
  return n;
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
  if u !~* '^https?://[^\s<>"]+$' or length(u) > 2000 then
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
revoke execute on function public.sign_comment() from public, anon, authenticated;
revoke execute on function public.sign_reply() from public, anon, authenticated;
revoke execute on function public.send_round(uuid, text), public.approve_version(uuid, text),
  public.create_project(text, text, int, text, jsonb), public.set_project_code(uuid, text),
  public.add_version(uuid, text, text), public.cancel_round(uuid, int), public.cancel_approval(uuid),
  public.set_delivery(uuid, text)
  from public, anon;
grant execute on function public.send_round(uuid, text), public.approve_version(uuid, text),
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
        || public._p(case when n = 1 then 'Le premier montage de ' || t || ' est en ligne.'
                          else 'La V' || n || ' de ' || t || ' est en ligne.' end)
        || case when n > 1 and note is not null then public._p('<b>Ce qui change&nbsp;:</b> ' || public._esc(note)) else '' end
        || public._p(case when remaining > 0 then
             'Regardez-la, cliquez sur l''image pour commenter au moment exact, puis envoyez tous vos retours d''un coup. '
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
    where p is null or l.project_id = p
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
  insert into public.mail_log (kind, project_id, recipients, subject, request_id, payload)
    values (l.kind, l.project_id, l.recipients, l.subject, rid, l.payload)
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
-- À FAIRE UNE FOIS : ajouter l'équipe BORDZZ (remplacer par les vrais emails)
-- --------------------------------------------------------------------------
-- insert into public.team (email, name) values
--   ('alex@exemple.fr', 'Alex'),
--   ('alan@exemple.fr', 'Alan'),
--   ('mathys@exemple.fr', 'Mathys'),
--   ('mael@exemple.fr', 'Maël')
-- on conflict (email) do update set name = excluded.name;
