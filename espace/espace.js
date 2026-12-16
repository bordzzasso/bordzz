/* ==========================================================================
   BORDZZ — Espace client : retours sur les montages (façon Frame.io)

   Deux modes, une seule interface :
   - EN LIGNE (par défaut) : Supabase pour les comptes et les données,
     Bunny Stream pour les vidéos. Toutes les règles (qui voit quoi, code du
     projet, nombre de tours, essais limités) sont vérifiées par le serveur :
     voir supabase/schema.sql.
   - DÉMO (espace/?demo) : les données restent dans le navigateur, pour
     montrer l'outil sans compte.

   Règle des tours de retours :
   - un tour = un envoi groupé de commentaires sur une version ;
   - un seul tour par version : après l'envoi, on attend la version suivante ;
   - quand les tours prévus au contrat sont utilisés, il reste à valider.
   Envoyer un tour ou valider demande le code du projet (sur le contrat signé).
   ========================================================================== */
(() => {
  'use strict';

  // Jamais dans le cadre d'un autre site : sinon une page piégée pourrait faire cliquer
  // un client ou l'équipe à son insu (« détournement de clic »)
  if (window.top !== window.self) {
    const msg = document.createElement('p');
    msg.textContent = 'Pour votre sécurité, ouvrez l\'espace directement sur bordzz.fr/espace/.';
    msg.style.cssText = 'padding:24px;font:14px/1.5 monospace;color:#dcdcd8';
    document.body.replaceChildren(msg);
    return;
  }

  const C = window.BZ_CONFIG || {};
  const E = C.espace || {};
  const MAIL = C.email || 'bordzz.asso@gmail.com';
  // Scripts externes : version figée + empreinte d'intégrité (le navigateur refuse un fichier modifié).
  // Pour changer de version : nouvelle adresse, nouvelle empreinte (openssl dgst -sha384 -binary | openssl base64 -A),
  // et mettre à jour la politique de sécurité (CSP) dans espace/index.html.
  const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/dist/umd/supabase.js';
  const HLS_JS = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.min.js';
  const TUS_JS = 'https://cdn.jsdelivr.net/npm/tus-js-client@4.3.1/dist/tus.min.js';
  const SRI = {
    [SUPABASE_JS]: 'sha384-A97u3Qnt9GZHURO9YJZRe7VQgGUeFzcv6I1oIGnUTxQrCxnpQMwR0/G8F2zt9abZ',
    [HLS_JS]: 'sha384-p9vgU/7IYJWd3I4STrtqxqR/2cAQlhIX7D/HrTnIMEjjcUox165b7se7sxmm3zDg',
    [TUS_JS]: 'sha384-UlHjK3F7TCQCEUpnoa1ohMbP2oaWB3Aypv4gMo511vaZ86uUZ0Zv7UzZ0J1zRUT1',
  };

  const $ = (s, c = document) => c.querySelector(s);
  const $$ = (s, c = document) => Array.from(c.querySelectorAll(s));
  const FPS = 25;
  const pad = (n) => String(n).padStart(2, '0');
  const toTC = (sec) => {
    const f = Math.max(0, Math.floor((sec || 0) * FPS + 0.001));
    const s = Math.floor(f / FPS);
    return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(f % FPS)}`;
  };
  const uid = () => Math.random().toString(36).slice(2, 10);
  const now = () => new Date().toISOString();
  const day = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  const hour = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const nth = (n) => (n === 1 ? '1er' : `${n}e`);
  const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const loadScript = (src) => new Promise((resolve, reject) => {
    if ($(`script[src="${src}"]`)) { resolve(); return; }
    const s = document.createElement('script');
    if (SRI[src]) { s.integrity = SRI[src]; s.crossOrigin = 'anonymous'; }
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Chargement impossible. Vérifiez votre connexion.'));
    document.head.appendChild(s);
  });

  const params = new URLSearchParams(location.search);
  const DEMO = params.has('demo') || !E.supabaseUrl || !E.supabaseKey;
  const PID = params.get('p');

  /* Messages courts en bas de l'écran */
  const toastEl = $('[data-toast]');
  let toastTimer = 0;
  function toast(msg, ok = false) {
    toastEl.textContent = msg;
    toastEl.classList.toggle('is-ok', ok);
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, ok ? 2600 : 5200);
  }
  function show(name) {
    $$('[data-screen]').forEach((s) => { s.hidden = s.dataset.screen !== name; });
  }

  // Les messages de Supabase, en français
  function fr(err) {
    const m = String((err && (err.message || err.error_description || err)) || '');
    if (/rate limit|too many|security purposes/i.test(m)) return 'Trop de demandes d\'affilée : patientez une minute et réessayez.';
    if (/invalid login credentials/i.test(m)) return 'Email ou mot de passe incorrect.';
    if (/expired|invalid.*(otp|token)|token.*(expired|invalid)/i.test(m)) return 'Ce lien ou ce code a expiré. Demandez-en un nouveau.';
    if (/email.*not.*confirmed/i.test(m)) return 'Adresse pas encore confirmée : ouvrez le mail de confirmation.';
    if (/signups? not allowed|invitée sur aucun|hook/i.test(m)) return 'Cette adresse n\'est invitée sur aucun projet BORDZZ. Utilisez l\'email auquel l\'équipe vous a invité.';
    if (/row-level security|permission denied|violates/i.test(m)) return 'Action refusée : vous n\'avez pas les droits pour faire ça.';
    if (/failed to fetch|network/i.test(m)) return 'Pas de connexion au serveur. Vérifiez votre réseau.';
    if (/could not find the function|schema cache/i.test(m)) return 'La base n\'est pas à jour : relancez supabase/schema.sql dans Supabase (SQL Editor).';
    return m || 'Une erreur est survenue.';
  }

  // Photos des versions (projets clients) : stockage privé Supabase, un dossier par projet
  const PHOTO_BUCKET = 'review-photos';

  /* Vidéo d'une version : identifiant Bunny → flux HLS ; sinon une adresse */
  // Un lien Bunny (page du lecteur, intégration, fichier du CDN) contient l'identifiant de la vidéo : on le garde seul
  const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  function bunnyId(v) {
    const s = String(v || '').trim();
    if (/mediadelivery\.net|b-cdn\.net|bunny/i.test(s) && GUID.test(s)) return s.match(GUID)[0].toLowerCase();
    return s;
  }
  function resolveVideo(v) {
    v = bunnyId(v);
    if (!v) return { src: null };
    if (/^(https?:)?\/\//i.test(v) || /^\.{0,2}\//.test(v) || /\.(mp4|webm|mov|m3u8)(\?|$)/i.test(v)) {
      return { src: v, poster: '', hls: /\.m3u8(\?|$)/i.test(v) };
    }
    if (/^[0-9a-f-]{30,40}$/i.test(v)) {
      if (!E.bunnyCdn) return { src: null, missing: true };
      return { src: `https://${E.bunnyCdn}/${v}/playlist.m3u8`, poster: `https://${E.bunnyCdn}/${v}/thumbnail.jpg`, hls: true };
    }
    return { src: null, missing: true };
  }

  /* ======================================================================
     DÉMO : tout reste dans le navigateur
     ====================================================================== */
  function demoAdapter() {
    const SRC = '../assets/video/projects/pagaille/version-courte.mp4';
    const PEOPLE = {
      client: { name: 'Camille', email: 'camille@pagaille.fr' },
      team: { name: 'Alex', email: MAIL },
    };
    const seed = () => ({
      title: 'Pagaille // Aftermovie',
      client: 'Festival Pagaille',
      roundsAllowed: 3,
      code: '4821',
      approved: null,
      delivery: null,
      versions: [
        { n: 1, video: SRC, note: 'Premier montage', at: '2026-11-20T18:00:00' },
        { n: 2, video: SRC, note: 'Corrections du premier tour', at: '2026-11-26T11:00:00' },
      ],
      rounds: [{ n: 1, v: 1, at: '2026-11-22T09:30:00', by: { ...PEOPLE.client } }],
      comments: [
        { id: uid(), v: 1, t: 2.4, role: 'client', who: 'Camille', email: PEOPLE.client.email, state: 'sent', round: 1, resolved: true, at: '2026-11-22T09:12:00', ink: null,
          text: 'Super ouverture. On peut garder le plan de la foule un peu plus longtemps ?',
          replies: [{ role: 'team', who: 'Alex', text: 'Oui : il dure deux secondes de plus dans la V2.', at: '2026-11-22T14:02:00' }] },
        { id: uid(), v: 1, t: 6.8, role: 'client', who: 'Camille', email: PEOPLE.client.email, state: 'sent', round: 1, resolved: true, at: '2026-11-22T09:20:00',
          ink: [[[0.74, 0.72], [0.95, 0.72], [0.95, 0.93], [0.74, 0.93], [0.74, 0.72]]],
          text: 'Le logo du festival doit apparaître ici, en bas à droite.',
          replies: [{ role: 'team', who: 'Alex', text: 'Ajouté, en blanc, à 80 % d\'opacité.', at: '2026-11-22T14:05:00' }] },
        { id: uid(), v: 1, t: 12.5, role: 'client', who: 'Camille', email: PEOPLE.client.email, state: 'sent', round: 1, resolved: true, at: '2026-11-22T09:26:00', ink: null,
          text: 'La musique couvre un peu trop les cris du public sur ce passage.',
          replies: [{ role: 'team', who: 'Alex', text: 'Musique baissée de 3 dB sur toute la séquence.', at: '2026-11-22T14:11:00' }] },
        { id: uid(), v: 2, t: 2.4, role: 'team', who: 'Alex', email: MAIL, state: 'sent', round: null, resolved: false, at: '2026-11-26T11:02:00', ink: null,
          text: 'Le plan de la foule rallongé commence ici, comme demandé.', replies: [] },
      ],
    });
    const KEY = 'bz-espace-demo-v3';
    let D;
    try { D = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch (e) { D = seed(); }
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(D)); } catch (e) { /* rien */ } };
    let role = 'client';
    try { role = sessionStorage.getItem('bz-espace-role') || 'client'; } catch (e) { /* rien */ }
    let tries = 0;
    let lockUntil = 0;
    const latestN = () => D.versions[D.versions.length - 1].n;
    const used = () => D.rounds.length;
    const canClient = () => !D.approved && !D.rounds.some((r) => r.v === latestN()) && used() < D.roundsAllowed;
    const checkCode = (code) => {
      const left = Math.ceil((lockUntil - Date.now()) / 1000);
      if (left > 0) return `Trop d'essais : réessayez dans ${left} s.`;
      if (String(code || '').replace(/\s/g, '') === D.code) { tries = 0; return null; }
      tries += 1;
      if (tries >= 5) { tries = 0; lockUntil = Date.now() + 60000; return 'Trop d\'essais : réessayez dans une minute.'; }
      return 'Ce n\'est pas le bon code.';
    };

    return {
      demo: true,
      get me() { return { ...PEOPLE[role], role }; },
      setRole(r) { role = r; try { sessionStorage.setItem('bz-espace-role', r); } catch (e) { /* rien */ } },
      code: () => D.code,
      reset() { try { localStorage.removeItem(KEY); } catch (e) { /* rien */ } D = seed(); },
      async load() {
        return {
          title: D.title,
          client: D.client,
          roundsAllowed: D.roundsAllowed,
          approved: D.approved,
          delivery: D.approved ? D.delivery || null : null,
          versions: D.versions.map((v) => ({ n: v.n, note: v.note, at: v.at, ...resolveVideo(v.video), hasVideo: !!v.video, photos: (v.photos || []).map((ph) => ({ ...ph })) })),
          rounds: D.rounds.slice(),
          comments: JSON.parse(JSON.stringify(D.comments.filter((c) => role === 'client' || c.state === 'sent'))),
          members: [{ ...PEOPLE.client }],
        };
      },
      async addComment({ v, t, text, ink, photo = null }) {
        if (role === 'client' && (!canClient() || v !== latestN())) throw new Error('Commentaires fermés sur cette version.');
        D.comments.push({ id: uid(), v, t, photo, text, role, who: PEOPLE[role].name, email: PEOPLE[role].email,
          state: role === 'team' ? 'sent' : 'draft', round: null, resolved: false, ink: ink && ink.length ? ink : null, at: now(), replies: [] });
        save();
      },
      async editComment(id, text) {
        const c = D.comments.find((x) => x.id === id && x.state === 'draft');
        if (c) c.text = text;
        save();
      },
      async deleteComment(id) {
        D.comments = D.comments.filter((c) => !(c.id === id && (c.state === 'draft' || role === 'team')));
        save();
      },
      async sendRound(code) {
        const err = checkCode(code);
        if (err) return { ok: false, error: err };
        if (!canClient()) return { ok: false, error: 'Aucun tour de retours n\'est disponible sur cette version.' };
        const drafts = D.comments.filter((c) => c.v === latestN() && c.state === 'draft');
        if (!drafts.length) return { ok: false, error: 'Aucun commentaire à envoyer.' };
        const n = used() + 1;
        const at = now();
        drafts.forEach((c) => { c.state = 'sent'; c.round = n; c.at = at; });
        D.rounds.push({ n, v: latestN(), at, by: { ...PEOPLE.client } });
        save();
        return { ok: true };
      },
      async approve(code) {
        if (D.approved) return { ok: false, error: 'Ce projet est déjà validé.' };
        const err = checkCode(code);
        if (err) return { ok: false, error: err };
        D.approved = { v: latestN(), at: now(), by: { ...PEOPLE.client } };
        D.comments = D.comments.filter((c) => c.state !== 'draft');
        save();
        return { ok: true };
      },
      async reply(id, text) {
        const c = D.comments.find((x) => x.id === id);
        if (c) c.replies.push({ role, who: PEOPLE[role].name, text, at: now() });
        save();
      },
      async setResolved(id, val) {
        const c = D.comments.find((x) => x.id === id);
        if (c) c.resolved = val;
        save();
      },
      async newVersion(video, note, photos = []) {
        const l = D.versions[D.versions.length - 1];
        // '' = la vidéo simulée de la démo ; null = version sans vidéo (photos seules)
        D.versions.push({ n: l.n + 1, video: video === '' ? l.video || SRC : video || (photos.length ? null : l.video), photos, note: note || `Corrections du ${nth(Math.max(1, used()))} tour`, at: now() });
        D.approved = null;
        D.delivery = null;
        save();
      },
      async setContract(n) { D.roundsAllowed = n; save(); },
      // Démo : les photos restent dans ce navigateur, en petit (rien ne part)
      async uploadPhoto(file) {
        const r = await pfPhoto(file, 1400, 0.72);
        return { src: r.canvas.toDataURL('image/jpeg', 0.72), w: r.w, h: r.h, name: file.name };
      },
      async removePhotos() {},
      async cancelRound(n) {
        D.comments = D.comments.filter((c) => !(c.role === 'client' && c.round === n));
        D.rounds = D.rounds.filter((r) => r.n !== n);
        save();
      },
      async cancelApproval() { D.approved = null; D.delivery = null; save(); },
      async setDelivery(url) {
        if (!D.approved) throw new Error('Le client doit d\'abord valider une version.');
        D.delivery = { url, at: now() };
        save();
      },
      subscribe() {},
      async mailLog() { return []; },
      async resendMail() {},
    };
  }

  /* ======================================================================
     EN LIGNE : Supabase
     ====================================================================== */
  function liveAdapter(sb, pid, me) {
    const must = (r) => { if (r.error) throw new Error(fr(r.error)); return r.data; };
    return {
      demo: false,
      me,
      async load() {
        const [p, vers, rnds, cmts, reps, mems] = await Promise.all([
          sb.from('projects').select('id,title,client_name,rounds_allowed,approved_version,approved_at,approved_by_email,approved_by_name,delivery_url,delivered_at').eq('id', pid).maybeSingle(),
          sb.from('versions').select('n,note,video,photos,created_at').eq('project_id', pid).order('n')
            .then((r) => (r.error && /photos/.test(r.error.message || '') ? sb.from('versions').select('n,note,video,created_at').eq('project_id', pid).order('n') : r)),
          sb.from('rounds').select('n,version_n,sent_at,sent_by_email,sent_by_name').eq('project_id', pid).is('cancelled_at', null).order('n'),
          sb.from('comments').select('id,version_n,t,photo,body,ink,role,state,round_n,resolved,author_email,author_name,created_at').eq('project_id', pid)
            .then((r) => (r.error && /photo/.test(r.error.message || '') ? sb.from('comments').select('id,version_n,t,body,ink,role,state,round_n,resolved,author_email,author_name,created_at').eq('project_id', pid) : r)),
          sb.from('replies').select('id,comment_id,body,role,author_name,created_at').eq('project_id', pid).order('created_at'),
          sb.from('project_members').select('email,name').eq('project_id', pid).order('email'),
        ]);
        const proj = must(p);
        if (!proj) throw new Error('Projet introuvable, ou vous n\'y avez pas accès.');
        const replies = must(reps);
        const members = must(mems);
        // Équipe : le devis d'où vient le projet (lien depuis la page du projet)
        let quote = null;
        if (me.role === 'team') {
          const qr = await sb.from('quotes').select('id,number').eq('project_id', pid).limit(1);
          if (!qr.error && qr.data && qr.data.length) [quote] = qr.data;
        }
        if (me.role === 'client') {
          const mine = members.find((m) => m.email === me.email);
          if (mine && mine.name) me.name = mine.name;
        }
        // Photos des versions : liens signés (le stockage est privé), valables 6 heures
        const vrows = must(vers);
        const paths = vrows.flatMap((v) => (Array.isArray(v.photos) ? v.photos.map((ph) => ph.path) : []));
        const signed = new Map();
        if (paths.length) {
          const r = await sb.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 6 * 3600);
          if (r.error) throw new Error(fr(r.error));
          (r.data || []).forEach((x) => { if (x.signedUrl) signed.set(x.path, x.signedUrl); });
        }
        return {
          title: proj.title,
          client: proj.client_name,
          roundsAllowed: proj.rounds_allowed,
          approved: proj.approved_version ? { v: proj.approved_version, at: proj.approved_at, by: { name: proj.approved_by_name, email: proj.approved_by_email } } : null,
          delivery: proj.delivery_url ? { url: proj.delivery_url, at: proj.delivered_at } : null,
          versions: vrows.map((v) => ({ n: v.n, note: v.note, at: v.created_at, ...resolveVideo(v.video), hasVideo: !!v.video,
            photos: (Array.isArray(v.photos) ? v.photos : []).map((ph) => ({ src: signed.get(ph.path) || '', w: ph.w, h: ph.h, name: ph.name || '', path: ph.path })) })),
          rounds: must(rnds).map((r) => ({ n: r.n, v: r.version_n, at: r.sent_at, by: { name: r.sent_by_name, email: r.sent_by_email } })),
          comments: must(cmts).map((c) => ({
            id: c.id, v: c.version_n, t: Number(c.t), photo: c.photo ?? null, text: c.body, ink: c.ink, role: c.role, state: c.state, round: c.round_n,
            resolved: c.resolved, who: c.author_name, email: c.author_email, at: c.created_at,
            replies: replies.filter((r) => r.comment_id === c.id).map((r) => ({ who: r.author_name, role: r.role, text: r.body, at: r.created_at })),
          })),
          members,
          quote,
        };
      },
      async addComment({ v, t, text, ink, photo = null }) {
        must(await sb.from('comments').insert({
          project_id: pid, version_n: v, t, body: text, ink: ink && ink.length ? ink : null,
          role: me.role, state: me.role === 'team' ? 'sent' : 'draft',
          ...(photo != null ? { photo } : {}),
        }));
      },
      async editComment(id, text) { must(await sb.from('comments').update({ body: text }).eq('id', id)); },
      async deleteComment(id) { must(await sb.from('comments').delete().eq('id', id)); },
      async sendRound(code) { return must(await sb.rpc('send_round', { p: pid, p_code: code })); },
      async approve(code, v) { return must(await sb.rpc('approve_version', { p: pid, p_code: code, p_version: v })); },
      async reply(id, text) { must(await sb.from('replies').insert({ comment_id: id, body: text })); },
      async setResolved(id, val) { must(await sb.from('comments').update({ resolved: val }).eq('id', id)); },
      async newVersion(video, note, photos = []) {
        if (!photos.length) { must(await sb.rpc('add_version', { p: pid, p_video: video, p_note: note })); return; }
        must(await sb.rpc('add_version_media', { p: pid, p_video: video || null, p_photos: photos.map(({ path, w, h, name }) => ({ path, w, h, name })), p_note: note }));
      },
      // Une photo de version : réduite à 2560 px, puis déposée dans le stockage privé du projet
      async uploadPhoto(file) {
        const r = await pfPhoto(file, 2560, 0.88);
        const path = `${pid}/${crypto.randomUUID()}.jpg`;
        const up = await sb.storage.from(PHOTO_BUCKET).upload(path, r.blob, { contentType: 'image/jpeg', upsert: false });
        if (up.error) {
          const m = up.error.message || '';
          if (/bucket not found/i.test(m)) throw new Error('Le stockage des photos n\'existe pas encore : relancez supabase/schema.sql dans Supabase.');
          throw new Error(fr(up.error));
        }
        return { path, w: r.w, h: r.h, name: file.name.slice(0, 200), src: r.thumb };
      },
      async removePhotos(paths) { if (paths.length) await sb.storage.from(PHOTO_BUCKET).remove(paths); },
      // Ménage : les photos du projet (avant de le supprimer)
      async removeAllPhotos() {
        const r = await sb.storage.from(PHOTO_BUCKET).list(pid, { limit: 1000 });
        const names = (r.data || []).map((f) => `${pid}/${f.name}`);
        for (let i = 0; i < names.length; i += 100) await sb.storage.from(PHOTO_BUCKET).remove(names.slice(i, i + 100));
      },
      async setContract(n) { must(await sb.from('projects').update({ rounds_allowed: n }).eq('id', pid)); },
      async cancelRound(n) { must(await sb.rpc('cancel_round', { p: pid, p_n: n })); },
      async cancelApproval() { must(await sb.rpc('cancel_approval', { p: pid })); },
      async addMember(email, name) { must(await sb.from('project_members').insert({ project_id: pid, email: email.toLowerCase(), name })); },
      async removeMember(email) { must(await sb.from('project_members').delete().eq('project_id', pid).eq('email', email)); },
      async setCode(code) { must(await sb.rpc('set_project_code', { p: pid, p_code: code })); },
      async deleteProject() {
        try { await this.removeAllPhotos(); } catch (e) { /* les photos restent : rien de grave */ }
        must(await sb.from('projects').delete().eq('id', pid));
      },
      async mailLog() { return must(await sb.rpc('mail_log_recent', { p: pid })) || []; },
      async resendMail(id) { return must(await sb.rpc('resend_mail', { p_id: id })); },
      async setDelivery(url) { must(await sb.rpc('set_delivery', { p: pid, p_url: url })); },
      async bunnyStart(title) { return must(await sb.rpc('bunny_upload_start', { p: pid, p_title: title })); },
      async bunnyStatus(guid) { return must(await sb.rpc('bunny_video_status', { p_guid: guid })); },
      async bunnyCancel(guid) { must(await sb.rpc('bunny_upload_cancel', { p_guid: guid })); },
      subscribe(onChange) {
        const ch = sb.channel(`projet-${pid}`);
        ['comments', 'replies', 'rounds', 'versions'].forEach((table) => {
          ch.on('postgres_changes', { event: '*', schema: 'public', table, filter: `project_id=eq.${pid}` }, onChange);
        });
        ch.subscribe();
      },
    };
  }

  /* ======================================================================
     L'INTERFACE DE RETOURS (la même pour la démo et la version en ligne)
     ====================================================================== */
  function startReview(api) {
    show('review');
    const video = $('[data-video]');
    const stage = $('[data-stage]');
    const canvas = $('[data-ink]');
    const ctx = canvas.getContext('2d');
    const timeline = $('[data-timeline]');
    const fill = $('[data-fill]');
    const head = $('[data-head]');
    const buf = $('[data-buf]');
    const marks = $('[data-marks]');
    const tip = $('[data-tip]');
    const tcEl = $('[data-tc]');
    const durEl = $('[data-dur]');
    const playBtn = $('[data-play]');
    const bigPlay = $('[data-bigplay]');
    const muteBtn = $('[data-mute]');
    const compose = $('[data-compose]');
    const composeText = $('[data-compose-text]');
    const composeTc = $('[data-compose-tc]');
    const drawBtn = $('[data-draw]');
    const drawClear = $('[data-draw-clear]');
    const drawHint = $('[data-draw-hint]');
    const stageEmpty = $('[data-stage-empty]');
    const locked = $('[data-locked]');
    const list = $('[data-comments]');
    const confirmDlg = $('[data-confirm]');
    const photoEl = $('[data-photo]');
    const mediaBox = $('[data-media]');
    const mediaList = $('[data-media-list]');
    const photoPrev = $('[data-photo-prev]');
    const photoNext = $('[data-photo-next]');
    const barEl = $('.review .bar');
    const composeAt = $('.compose__at');

    let S = { title: '', client: '', roundsAllowed: 0, approved: null, versions: [], rounds: [], comments: [], members: [] };
    let curV = 0;
    let curPhoto = null; // null = la vidéo ; sinon le numéro de la photo affichée (0 = la première)
    let mediaV = -1; // la version pour laquelle curPhoto a été choisi
    let filter = 'all';
    let activeId = null;
    let editingId = null;
    let replyingId = null;
    let busy = false;
    const role = () => api.me.role;

    $('[data-demo]').hidden = !api.demo;
    $('[data-back]').hidden = api.demo;
    if (api.me.role === 'team') $('[data-back]').href = '?projets';
    $$('[data-live-only]').forEach((b) => { b.hidden = api.demo; });

    /* ------------------------------ État dérivé ------------------------------ */
    const latest = () => S.versions[S.versions.length - 1] || null;
    const latestN = () => (latest() ? latest().n : 0);
    const version = (n) => S.versions.find((v) => v.n === n) || latest();
    const roundsUsed = () => S.rounds.length;
    const roundOn = (n) => S.rounds.find((r) => r.v === n);
    const drafts = () => S.comments.filter((c) => c.v === latestN() && c.state === 'draft');
    // Les commentaires de la vidéo d'abord (par temps), puis ceux des photos (par photo)
    const ofVersion = (n) => S.comments.filter((c) => c.v === n).sort((a, b) => (a.photo ?? -1) - (b.photo ?? -1) || a.t - b.t || String(a.at).localeCompare(String(b.at)));
    const onVideo = (n) => ofVersion(n).filter((c) => c.photo == null);
    const photosOf = (n) => { const v = version(n); return v && v.photos ? v.photos : []; };
    const isPhotoOnly = (n) => { const v = version(n); return !!v && !v.hasVideo && photosOf(n).length > 0; };
    const where = (c) => (c.photo != null ? `Photo ${c.photo + 1}` : toTC(c.t));

    function clientState() {
      if (!latest()) return 'none';
      if (S.approved) return 'approved';
      if (curV !== latestN()) return 'old';
      if (roundOn(latestN())) return 'waiting';
      if (roundsUsed() >= S.roundsAllowed) return 'exhausted';
      return 'open';
    }
    const canComment = () => (role() === 'team' ? !!latest() : clientState() === 'open');

    /* ------------------------------ Données ------------------------------ */
    // remote : rechargement déclenché par l'autre côté (temps réel, retour sur l'onglet)
    async function refresh(keepV = true, remote = false) {
      const before = latestN();
      const wasOnLatest = curV === before;
      try {
        S = await api.load();
      } catch (e) {
        toast(fr(e));
        return;
      }
      const now = latestN();
      if (!keepV || !S.versions.some((v) => v.n === curV)) curV = now;
      else if (remote && before && now > before) {
        // Nouvelle version en ligne : on y passe si on ne fait rien en cours, sinon on prévient
        const idle = video.paused && !composeText.value.trim() && !pendingInk.length && editingId === null;
        if (wasOnLatest && idle) { curV = now; toast(`La V${now} est en ligne.`, true); }
        else toast(`La V${now} est en ligne : choisissez-la dans « Version ».`, true);
      }
      await loadVersion();
      render();
    }
    // Une action, puis on recharge
    async function act(fn, okMsg) {
      if (busy) return false;
      busy = true;
      try {
        await fn();
        if (okMsg) toast(okMsg, true);
        await refresh();
        return true;
      } catch (e) {
        toast(fr(e));
        return false;
      } finally {
        busy = false;
      }
    }

    /* ------------------------------ Dessin ------------------------------ */
    let inkMode = false;
    let pendingInk = [];
    let shownInk = null;
    let stroke = null;

    function contentRect() {
      const W = stage.clientWidth;
      const H = stage.clientHeight;
      const ph = curPhoto != null ? photosOf(curV)[curPhoto] : null;
      const vw = ph ? photoEl.naturalWidth || ph.w || 16 : video.videoWidth || 16;
      const vh = ph ? photoEl.naturalHeight || ph.h || 9 : video.videoHeight || 9;
      const s = Math.min(W / vw, H / vh);
      const w = vw * s;
      const h = vh * s;
      return { x: (W - w) / 2, y: (H - h) / 2, w, h, W, H };
    }
    function sizeCanvas() {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(stage.clientWidth * dpr);
      canvas.height = Math.round(stage.clientHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawInk();
    }
    function drawInk() {
      const r = contentRect();
      ctx.clearRect(0, 0, r.W, r.H);
      const strokes = pendingInk.length || inkMode ? pendingInk : shownInk || [];
      ctx.lineWidth = 3.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#ff3b1f';
      ctx.shadowColor = 'rgba(0,0,0,.45)';
      ctx.shadowBlur = 4;
      strokes.forEach((st) => {
        if (!Array.isArray(st) || !st.length) return;
        ctx.beginPath();
        st.forEach(([x, y], i) => {
          const px = r.x + x * r.w;
          const py = r.y + y * r.h;
          if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
        });
        if (st.length === 1) ctx.lineTo(r.x + st[0][0] * r.w + 0.1, r.y + st[0][1] * r.h);
        ctx.stroke();
      });
    }
    function toInk(e) {
      const b = canvas.getBoundingClientRect();
      const r = contentRect();
      const x = (e.clientX - b.left - r.x) / r.w;
      const y = (e.clientY - b.top - r.y) / r.h;
      return [Math.min(1, Math.max(0, +x.toFixed(4))), Math.min(1, Math.max(0, +y.toFixed(4)))];
    }
    canvas.addEventListener('pointerdown', (e) => {
      if (!inkMode) return;
      canvas.setPointerCapture(e.pointerId);
      stroke = [toInk(e)];
      pendingInk.push(stroke);
      drawInk();
      drawClear.hidden = false;
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!stroke) return;
      stroke.push(toInk(e));
      drawInk();
    });
    const endStroke = () => { stroke = null; };
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);

    function setInkMode(on) {
      inkMode = on;
      if (on) { video.pause(); shownInk = null; }
      stage.classList.toggle('is-drawing', on);
      drawBtn.setAttribute('aria-pressed', String(on));
      drawHint.hidden = !on;
      drawInk();
    }
    drawBtn.addEventListener('click', () => {
      setInkMode(!inkMode);
      if (inkMode) composeText.focus({ preventScroll: true });
    });
    drawClear.addEventListener('click', () => {
      pendingInk = [];
      drawClear.hidden = true;
      drawInk();
    });

    /* ------------------------------ Lecteur ------------------------------ */
    let hls = null;
    let currentSrc = null;
    async function loadVersion() {
      const v = version(curV);
      let msg = '';
      if (!v) {
        msg = role() === 'team'
          ? 'Aucune version en ligne. Mettez la première en ligne avec le bouton à droite.'
          : 'Le premier montage arrive bientôt : vous serez prévenu dès qu\'il est en ligne.';
      } else if (v.missing) {
        msg = 'Vidéo introuvable : il manque le réglage Bunny (CDN Hostname) dans js/config.js.';
      }
      stageEmpty.textContent = msg;
      stageEmpty.hidden = !msg;
      if (msg || !v.src) {
        if (hls) { hls.destroy(); hls = null; }
        currentSrc = null;
        video.removeAttribute('src');
        video.load();
        return;
      }
      if (currentSrc === v.src) return;
      currentSrc = v.src;
      if (hls) { hls.destroy(); hls = null; }
      renderQuality();
      video.poster = v.poster || '';
      // hls.js partout où le navigateur a MediaSource (qualité au choix, départ net) ;
      // lecture native du flux sinon (iPhone)
      if (v.hls && (window.MediaSource || !video.canPlayType('application/vnd.apple.mpegurl'))) {
        try {
          await loadScript(HLS_JS);
          if (window.Hls && window.Hls.isSupported()) {
            // On juge une image : on part d'une bonne qualité (estimation de débit
            // de départ à 5 Mb/s au lieu de 0,5) et on ne la limite pas à la taille du lecteur
            hls = new window.Hls({ abrEwmaDefaultEstimate: 5e6, capLevelToPlayerSize: false });
            hls.loadSource(v.src);
            hls.attachMedia(video);
            hls.on(window.Hls.Events.MANIFEST_PARSED, () => renderQuality());
            hls.on(window.Hls.Events.LEVEL_SWITCHED, () => renderQuality());
            hls.on(window.Hls.Events.ERROR, (ev, data) => {
              if (data && data.fatal) videoFailed(data.response && data.response.code);
            });
            return;
          }
        } catch (e) { toast(fr(e)); }
      }
      video.src = v.src;
    }
    // Qualité (seulement avec hls.js : Safari gère seul le flux)
    const qWrap = $('[data-quality-wrap]');
    const qSel = $('[data-quality]');
    function renderQuality() {
      const levels = hls ? hls.levels || [] : [];
      qWrap.hidden = levels.length < 2;
      if (qWrap.hidden) return;
      const order = levels.map((l, i) => [l.height || 0, i]).sort((a, b) => b[0] - a[0]);
      const playing = levels[hls.currentLevel];
      const auto = hls.autoLevelEnabled;
      const opts = [['-1', `Auto${auto && playing ? ` · ${playing.height}p` : ''}`], ...order.map(([h, i]) => [String(i), `${h}p`])];
      qSel.replaceChildren(...opts.map(([val, label]) => { const o = el('option', '', label); o.value = val; return o; }));
      qSel.value = auto ? '-1' : String(hls.manualLevel ?? hls.currentLevel);
    }
    qSel.addEventListener('change', () => {
      if (!hls) return;
      const n = Number(qSel.value);
      if (n < 0) hls.currentLevel = -1;
      else hls.currentLevel = n; // bascule tout de suite, même à l'arrêt
      renderQuality();
    });
    // La vidéo ne se charge pas : on dit pourquoi, sur l'image (et pas seulement dans un message qui disparaît)
    function videoFailed(code) {
      let msg;
      if (code === 403) {
        msg = role() === 'team'
          ? `Bunny refuse de lire la vidéo depuis cette adresse (${location.host}). Ajoutez-la dans Bunny → Stream → la bibliothèque → Security → Allowed domains.`
          : 'La vidéo ne peut pas être lue ici pour le moment. Prévenez l\'équipe BORDZZ.';
      } else if (code === 404) {
        msg = role() === 'team'
          ? 'Vidéo introuvable sur Bunny : vérifiez l\'identifiant (Video ID), ou attendez la fin de l\'encodage (quelques minutes après l\'envoi).'
          : 'La vidéo est encore en préparation. Réessayez dans quelques minutes.';
      } else {
        msg = 'La vidéo ne se charge pas. Vérifiez votre connexion, puis rechargez la page.';
      }
      stageEmpty.textContent = msg;
      stageEmpty.hidden = false;
    }
    video.addEventListener('error', () => { if (currentSrc && !hls) videoFailed(); });
    const togglePlay = () => { if (!currentSrc) return; if (video.paused) video.play().catch(() => {}); else video.pause(); };
    function seek(t) {
      stage.classList.add('is-started');
      const d = video.duration || 0;
      video.currentTime = Math.min(Math.max(0, t), d ? d - 0.001 : t);
      tick();
    }
    function step(n) {
      video.pause();
      seek(video.currentTime + n / FPS);
    }

    playBtn.addEventListener('click', togglePlay);
    bigPlay.addEventListener('click', togglePlay);
    video.addEventListener('click', () => { if (!inkMode) togglePlay(); });
    $$('[data-step]').forEach((b) => b.addEventListener('click', () => step(Number(b.dataset.step))));
    $('[data-rate]').addEventListener('change', (e) => { video.playbackRate = Number(e.target.value); });
    muteBtn.addEventListener('click', () => { video.muted = !video.muted; });
    video.addEventListener('volumechange', () => {
      muteBtn.textContent = video.muted ? 'MUET' : 'SON';
      muteBtn.setAttribute('aria-pressed', String(video.muted));
    });
    function toggleFull() {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (stage.requestFullscreen) stage.requestFullscreen().catch(() => {});
      else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    }
    $('[data-full]').addEventListener('click', toggleFull);
    document.addEventListener('fullscreenchange', () => requestAnimationFrame(sizeCanvas));

    let raf = 0;
    function loop() {
      tick();
      if (!video.paused) raf = requestAnimationFrame(loop);
    }
    video.addEventListener('play', () => {
      stage.classList.add('is-playing', 'is-started');
      playBtn.textContent = '❚❚';
      playBtn.setAttribute('aria-label', 'Pause (K)');
      if (inkMode) setInkMode(false);
      if (shownInk) { shownInk = null; drawInk(); }
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    });
    video.addEventListener('pause', () => {
      stage.classList.remove('is-playing');
      playBtn.textContent = '▶';
      playBtn.setAttribute('aria-label', 'Lecture (K)');
      tick();
    });
    ['seeked', 'timeupdate', 'progress'].forEach((ev) => video.addEventListener(ev, () => { if (video.paused) tick(); }));
    video.addEventListener('loadedmetadata', () => {
      durEl.textContent = toTC(video.duration);
      timeline.setAttribute('aria-valuemax', String(Math.floor(video.duration)));
      sizeCanvas();
      renderMarks();
      tick();
    });
    new ResizeObserver(sizeCanvas).observe(stage);

    let lastActive = null;
    function tick() {
      if (curPhoto != null) { markActive(); return; }
      const t = video.currentTime || 0;
      const d = video.duration || 0;
      const p = d ? (t / d) * 100 : 0;
      tcEl.textContent = toTC(t);
      composeTc.textContent = toTC(t);
      fill.style.width = `${p}%`;
      head.style.left = `${p}%`;
      if (d && video.buffered.length) buf.style.width = `${(video.buffered.end(video.buffered.length - 1) / d) * 100}%`;
      timeline.setAttribute('aria-valuenow', String(Math.floor(t)));
      timeline.setAttribute('aria-valuetext', toTC(t));
      let near = null;
      onVideo(curV).forEach((c) => {
        if (Math.abs(c.t - t) < 0.6 && (!near || Math.abs(c.t - t) < Math.abs(near.t - t))) near = c;
      });
      const id = near ? near.id : activeId;
      if (id !== lastActive) {
        lastActive = id;
        $$('.cmt', list).forEach((e) => e.classList.toggle('is-active', e.dataset.id === id));
        $$('.mark', marks).forEach((e) => e.classList.toggle('is-active', e.dataset.id === id));
      }
      if (shownInk && activeId && S.comments.some((c) => c.id === activeId && c.photo != null)) { shownInk = null; drawInk(); }
      if (shownInk && activeId) {
        const a = S.comments.find((c) => c.id === activeId);
        if (!a || Math.abs(a.t - t) > 1 / FPS + 0.01) { shownInk = null; drawInk(); }
      }
    }

    // Photo : les commentaires de la photo affichée sont en surbrillance
    function markActive() {
      const key = `p${curPhoto}:${activeId}`;
      if (key === lastActive) return;
      lastActive = key;
      $$('.cmt', list).forEach((e) => {
        const c = S.comments.find((x) => x.id === e.dataset.id);
        e.classList.toggle('is-active', !!c && (c.id === activeId || c.photo === curPhoto));
      });
    }
    // Afficher la vidéo (k = null) ou la photo k de la version en cours
    function setPhoto(k, { keepInk = false } = {}) {
      const ph = photosOf(curV);
      if (k != null) k = Math.max(0, Math.min(ph.length - 1, k));
      if (k != null && !ph.length) k = null;
      const changed = k !== curPhoto;
      curPhoto = k;
      mediaV = curV;
      const on = k != null;
      stage.classList.toggle('is-photo', on);
      photoEl.hidden = !on;
      barEl.hidden = on;
      photoPrev.hidden = !on || ph.length < 2;
      photoNext.hidden = !on || ph.length < 2;
      const keys = $('.compose__keys');
      if (keys) {
        if (!keys.dataset.video) keys.dataset.video = keys.textContent;
        keys.textContent = on ? 'Entrée ajoute · Maj + Entrée va à la ligne · ← → photo précédente / suivante · C commenter' : keys.dataset.video;
      }
      if (on) {
        video.pause();
        stage.classList.add('is-started');
        if (photoEl.getAttribute('src') !== ph[k].src) photoEl.src = ph[k].src;
        photoEl.alt = `Photo ${k + 1}${ph[k].name ? ` · ${ph[k].name}` : ''}`;
        composeAt.firstChild.textContent = 'Commentaire sur la ';
        composeTc.textContent = `photo ${k + 1}`;
      } else {
        composeAt.firstChild.textContent = 'Commentaire à ';
        composeTc.textContent = toTC(video.currentTime || 0);
      }
      if (changed) {
        if (!keepInk) { shownInk = null; activeId = null; }
        pendingInk = [];
        drawClear.hidden = true;
        if (inkMode) setInkMode(false);
      }
      $$('.media__item', mediaList).forEach((b) => b.setAttribute('aria-current', String(b.dataset.k === String(k))));
      const cur = $('.media__item[aria-current="true"]', mediaList);
      if (cur && changed) cur.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      lastActive = null;
      drawInk();
      tick();
    }
    photoEl.addEventListener('load', () => drawInk());
    photoPrev.addEventListener('click', () => setPhoto((curPhoto + photosOf(curV).length - 1) % photosOf(curV).length));
    photoNext.addEventListener('click', () => setPhoto((curPhoto + 1) % photosOf(curV).length));
    // Glisser du doigt sur la photo : gauche / droite
    let swipeX = null;
    photoEl.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse' && !inkMode) swipeX = e.clientX; });
    photoEl.addEventListener('pointerup', (e) => {
      if (swipeX === null) return;
      const dx = e.clientX - swipeX;
      swipeX = null;
      if (Math.abs(dx) > 50) (dx < 0 ? photoNext : photoPrev).click();
    });

    // La bande des médias : la vidéo (s'il y en a une) puis chaque photo, avec le nombre de commentaires
    function renderMedia() {
      const v = version(curV);
      const ph = photosOf(curV);
      if (mediaV !== curV) { curPhoto = null; if (isPhotoOnly(curV)) curPhoto = 0; }
      mediaBox.hidden = !ph.length;
      const count = (k) => ofVersion(curV).filter((c) => c.photo === k).length;
      const items = [];
      if (ph.length && v && v.hasVideo) {
        const b = el('button', 'media__item media__item--video', '▶ Vidéo');
        b.type = 'button';
        b.dataset.k = 'null';
        const n = count(null);
        if (n) b.append(el('span', 'media__c', String(n)));
        b.addEventListener('click', () => setPhoto(null));
        items.push(el('li'));
        items[items.length - 1].append(b);
      }
      ph.forEach((p, k) => {
        const b = el('button', 'media__item');
        b.type = 'button';
        b.dataset.k = String(k);
        b.setAttribute('aria-label', `Photo ${k + 1}${p.name ? ` · ${p.name}` : ''}`);
        const im = el('img');
        im.alt = '';
        im.loading = 'lazy';
        im.src = p.src;
        b.append(im, el('span', 'media__n', String(k + 1).padStart(2, '0')));
        const n = count(k);
        if (n) b.append(el('span', 'media__c', String(n)));
        b.addEventListener('click', () => setPhoto(k));
        const li = el('li');
        li.append(b);
        items.push(li);
      });
      mediaList.replaceChildren(...items);
      setPhoto(curPhoto, { keepInk: true });
    }

    function goTo(c, scroll) {
      stage.classList.add('is-started');
      activeId = c.id;
      if (c.photo != null) {
        setPhoto(c.photo, { keepInk: true });
        activeId = c.id;
        shownInk = c.ink || null;
        if (inkMode) setInkMode(false);
        drawInk();
        lastActive = null;
        tick();
        if (scroll) {
          const e = $(`.cmt[data-id="${c.id}"]`, list);
          if (e) e.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        return;
      }
      if (curPhoto != null) setPhoto(null, { keepInk: true });
      activeId = c.id;
      video.pause();
      seek(c.t);
      shownInk = c.ink || null;
      if (inkMode) setInkMode(false);
      drawInk();
      lastActive = null;
      tick();
      if (scroll) {
        const e = $(`.cmt[data-id="${c.id}"]`, list);
        if (e) e.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }

    const tlTime = (e) => {
      const r = timeline.getBoundingClientRect();
      return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (video.duration || 0);
    };
    let scrubbing = false;
    timeline.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.mark') || !currentSrc) return;
      scrubbing = true;
      timeline.setPointerCapture(e.pointerId);
      video.pause();
      seek(tlTime(e));
    });
    timeline.addEventListener('pointermove', (e) => {
      if (scrubbing) seek(tlTime(e));
      if (e.target.closest('.mark') || !video.duration) return;
      const r = timeline.getBoundingClientRect();
      tip.hidden = false;
      tip.textContent = toTC(tlTime(e));
      tip.style.left = `${e.clientX - r.left}px`;
    });
    timeline.addEventListener('pointerup', () => { scrubbing = false; });
    timeline.addEventListener('pointerleave', () => { tip.hidden = true; });
    timeline.addEventListener('keydown', (e) => {
      const big = e.shiftKey ? 5 : 1;
      if (e.key === 'ArrowLeft') seek(video.currentTime - big);
      else if (e.key === 'ArrowRight') seek(video.currentTime + big);
      else if (e.key === 'Home') seek(0);
      else if (e.key === 'End') seek(video.duration || 0);
      else return;
      e.preventDefault();
    });

    function renderMarks() {
      const d = video.duration || 0;
      marks.replaceChildren(...(d ? onVideo(curV) : []).map((c) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `mark${c.state === 'draft' ? ' mark--draft' : ''}${c.role === 'team' ? ' mark--team' : ''}${c.resolved ? ' mark--done' : ''}`;
        b.style.left = `${Math.min(100, (c.t / d) * 100)}%`;
        b.dataset.id = c.id;
        b.setAttribute('aria-label', `${toTC(c.t)} — ${c.text}`);
        b.addEventListener('click', () => goTo(c, true));
        b.addEventListener('pointerenter', () => {
          tip.hidden = false;
          tip.textContent = `${toTC(c.t)} · ${c.text}`;
          tip.style.left = b.style.left;
        });
        b.addEventListener('pointerleave', () => { tip.hidden = true; });
        return b;
      }));
      lastActive = null;
    }

    /* ------------------------------ Écrire ------------------------------ */
    composeText.addEventListener('focus', () => { video.pause(); });
    composeText.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        compose.requestSubmit();
      } else if (e.key === 'Escape') {
        composeText.blur();
        if (inkMode) setInkMode(false);
      }
    });
    compose.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = composeText.value.trim();
      if (!text || !canComment()) { composeText.focus(); return; }
      const ink = pendingInk;
      const photo = curPhoto;
      const t = photo != null ? 0 : Math.round(video.currentTime * FPS) / FPS;
      const ok = await act(() => api.addComment({ v: curV, t, text, ink, photo }));
      if (!ok) return;
      pendingInk = [];
      drawClear.hidden = true;
      setInkMode(false);
      composeText.value = '';
      const added = ofVersion(curV).filter((c) => (c.photo ?? null) === photo && Math.abs(c.t - t) < 0.001).pop();
      if (added) activeId = added.id;
      shownInk = ink.length ? ink : null;
      drawInk();
      lastActive = null;
      tick();
    });

    /* ------------------------------ Raccourcis ------------------------------ */
    document.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t.closest && t.closest('textarea, input, select, dialog')) return;
      const k = e.key.toLowerCase();
      if (curPhoto != null) {
        // Photo affichée : ← → pour changer de photo
        if (k === 'arrowleft' && photosOf(curV).length > 1) photoPrev.click();
        else if (k === 'arrowright' && photosOf(curV).length > 1) photoNext.click();
        else if (k === 'f') toggleFull();
        else if (k === 'c' && canComment()) composeText.focus();
        else if (k === 'escape' && inkMode) setInkMode(false);
        else return;
        e.preventDefault();
        return;
      }
      if (k === 'k' || (k === ' ' && !t.closest('button'))) togglePlay();
      else if (k === 'j') seek(video.currentTime - (e.shiftKey ? 1 : 5));
      else if (k === 'l') seek(video.currentTime + (e.shiftKey ? 1 : 5));
      else if (k === ',') step(-1);
      else if (k === '.') step(1);
      else if (k === 'f') toggleFull();
      else if (k === 'm') video.muted = !video.muted;
      else if (k === 'c' && canComment()) composeText.focus();
      else if (k === 'escape' && inkMode) setInkMode(false);
      else return;
      e.preventDefault();
    });

    /* ------------------------------ Confirmation ------------------------------ */
    const codeWrap = $('[data-confirm-code-wrap]');
    const codeInput = $('[data-confirm-code]');
    const codeErr = $('[data-confirm-err]');
    const whoLine = $('[data-confirm-who]');
    const okBtn = $('[data-confirm-ok]');

    // signed : l'action engage le client → code du projet, vérifié par le serveur
    function ask({ title, text, ok, signed = false, action }) {
      return new Promise((resolve) => {
        $('[data-confirm-title]').textContent = title;
        $('[data-confirm-text]').textContent = text;
        okBtn.textContent = ok;
        const needCode = signed && role() === 'client';
        codeWrap.hidden = !needCode;
        codeWrap.classList.remove('is-wrong');
        codeInput.value = '';
        codeErr.textContent = '';
        whoLine.hidden = !needCode;
        whoLine.textContent = api.demo
          ? `Au nom de ${api.me.name} (${api.me.email}). L'équipe BORDZZ voit qui a envoyé, et quand.`
          : `Au nom de ${api.me.name} (${api.me.email}). Chaque personne du projet en reçoit la confirmation par mail.`;
        let running = false;
        const showErr = (m) => {
          if (!needCode) { toast(m); return; }
          codeErr.textContent = m;
          codeWrap.classList.remove('is-wrong');
          void codeWrap.offsetWidth;
          codeWrap.classList.add('is-wrong');
          codeInput.select();
        };
        const onOk = async (e) => {
          e.preventDefault();
          if (running) return;
          if (needCode && !codeInput.value.trim()) { showErr('Entrez le code du projet.'); return; }
          running = true;
          okBtn.disabled = true;
          try {
            const r = await action(needCode ? codeInput.value.trim() : undefined);
            if (r && r.ok === false) showErr(r.error || 'Refusé.');
            else confirmDlg.close('ok');
          } catch (err) {
            showErr(fr(err));
          } finally {
            running = false;
            okBtn.disabled = false;
          }
        };
        const onKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); okBtn.click(); } };
        okBtn.addEventListener('click', onOk);
        codeInput.addEventListener('keydown', onKey);
        confirmDlg.addEventListener('close', () => {
          okBtn.removeEventListener('click', onOk);
          codeInput.removeEventListener('keydown', onKey);
          resolve(confirmDlg.returnValue === 'ok');
        }, { once: true });
        confirmDlg.returnValue = '';
        confirmDlg.showModal();
        if (needCode) codeInput.focus();
      });
    }

    $('[data-send]').addEventListener('click', async () => {
      const n = roundsUsed() + 1;
      const k = drafts().length;
      const last = n >= S.roundsAllowed;
      const done = await ask({
        title: `Envoyer le ${nth(n)} tour ?`,
        text: `Vous envoyez ${plural(k, 'commentaire', 'commentaires')} et vous utilisez votre ${nth(n)} tour de retours sur ${S.roundsAllowed}. Ensuite, ils ne sont plus modifiables : on prépare la V${latestN() + 1} à partir de vos retours.${last ? ' C\'est le dernier tour prévu au contrat.' : ''}`,
        ok: 'Envoyer mes retours',
        signed: true,
        action: (code) => api.sendRound(code),
      });
      if (done) { toast('Retours envoyés. Merci !', true); refresh(); }
    });
    $('[data-approve]').addEventListener('click', async () => {
      const k = drafts().length;
      const seen = latestN(); // la version annoncée dans la fenêtre : si une autre arrive entre-temps, la base refuse
      const done = await ask({
        title: `Valider la V${seen} ?`,
        text: `Vous validez la V${seen} comme version finale. On prépare les fichiers à télécharger.${k ? ` Vos ${plural(k, 'brouillon non envoyé', 'brouillons non envoyés')} seront effacés.` : ''}`,
        ok: 'Valider la version',
        signed: true,
        action: (code) => api.approve(code, seen),
      });
      if (done) { toast('Version validée. Merci !', true); refresh(); }
    });

    /* Équipe : nouvelle version — le fichier part directement chez Bunny, ou on colle un identifiant */
    const vDlg = $('[data-version-dlg]');
    const vVideo = $('[data-version-video]');
    const vNote = $('[data-version-note]');
    const vErr = $('[data-version-err]');
    const vFile = $('[data-version-file]');
    const vOk = $('[data-version-ok]');
    const drop = $('[data-drop]');
    const upBox = $('[data-up]');
    const upFill = $('[data-up-fill]');
    const upState = $('[data-up-state]');
    const upGuid = $('[data-up-guid]');
    const manual = $('[data-version-manual]');
    let picked = null;
    let upJob = null;
    // Les photos choisies pour la nouvelle version
    const vPhotoIn = $('[data-vphoto-file]');
    const vPhotoDrop = $('[data-vphoto-drop]');
    let vPhotos = [];
    function pickPhotos(files) {
      const add = [...files].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name));
      const seen = new Set(vPhotos.map((f) => `${f.name}|${f.size}`));
      add.forEach((f) => { if (!seen.has(`${f.name}|${f.size}`) && vPhotos.length < 200) { seen.add(`${f.name}|${f.size}`); vPhotos.push(f); } });
      const total = vPhotos.reduce((a, f) => a + f.size, 0);
      vPhotoDrop.classList.toggle('has-file', vPhotos.length > 0);
      $('[data-vphoto-label]').textContent = vPhotos.length ? `${plural(vPhotos.length, 'photo choisie', 'photos choisies')} · ${size(total)}` : '+ Des photos (avec ou sans vidéo) : glissez-les ici';
      $('[data-vphoto-sub]').textContent = vPhotos.length ? 'Cliquez pour en ajouter d\'autres · elles seront réduites à 2560 px avant l\'envoi' : 'JPEG ou PNG en pleine taille : elles sont réduites à 2560 px avant l\'envoi. 200 au plus.';
      vErr.textContent = '';
    }
    vPhotoIn.addEventListener('change', () => { pickPhotos(vPhotoIn.files || []); vPhotoIn.value = ''; });
    ['dragenter', 'dragover'].forEach((ev) => vPhotoDrop.addEventListener(ev, () => vPhotoDrop.classList.add('is-over')));
    ['dragleave', 'drop'].forEach((ev) => vPhotoDrop.addEventListener(ev, () => vPhotoDrop.classList.remove('is-over')));
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const size = (b) => (b >= 1e9 ? `${(b / 1073741824).toFixed(1)} Go` : `${(b / 1048576).toFixed(b >= 1e8 ? 0 : 1)} Mo`).replace('.', ',');
    function pick(file) {
      picked = file || null;
      vErr.textContent = '';
      drop.classList.toggle('has-file', !!picked);
      $('[data-drop-label]').textContent = picked ? picked.name : 'Glissez la vidéo ici, ou cliquez pour la choisir';
      $('[data-drop-sub]').textContent = picked ? `${size(picked.size)} · cliquez pour changer de fichier` : 'MP4, MOV… sans la compresser : Bunny s\'en charge.';
      if (picked && picked.type && !picked.type.startsWith('video/')) { vErr.textContent = 'Ce fichier n\'est pas une vidéo.'; picked = null; drop.classList.remove('has-file'); }
    }
    function showUp(frac, text) {
      upBox.hidden = false;
      upFill.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
      upState.textContent = text;
    }
    function setBusy(on) {
      vOk.disabled = on;
      vOk.textContent = on ? 'Envoi en cours…' : 'Mettre en ligne';
      vFile.disabled = on;
      vPhotoIn.disabled = on;
      vPhotoDrop.classList.toggle('is-busy', on);
      vNote.disabled = on;
      manual.hidden = on;
      drop.classList.toggle('is-busy', on);
    }
    function resetDialog() {
      vFile.value = '';
      pick(null);
      vPhotos = [];
      pickPhotos([]);
      upBox.hidden = true;
      upGuid.hidden = true;
      upFill.style.width = '0';
      manual.open = false;
      vVideo.value = '';
      setBusy(false);
    }
    vFile.addEventListener('change', () => pick(vFile.files && vFile.files[0]));
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.add('is-over')));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('is-over')));

    async function abortJob(job) {
      job.aborted = true;
      if (job.photos && job.photos.length && !api.demo) { try { await api.removePhotos(job.photos.map((x) => x.path)); } catch (e) { /* rien */ } }
      if (job.upload) { try { await job.upload.abort(true); } catch (e) { /* rien */ } }
      if (job.guid && !api.demo) { try { await api.bunnyCancel(job.guid); } catch (e) { /* rien */ } }
    }
    // file : la vidéo à envoyer chez Bunny (ou null) ; manual : un identifiant Bunny / une adresse collés (ou '')
    async function uploadVersion(file, note, manual = '') {
      const n = latestN() + 1;
      const job = { aborted: false, guid: null, upload: null, photos: [] };
      upJob = job;
      setBusy(true);
      try {
        // 1. Les photos (une par une : réduites ici, puis déposées dans le stockage privé du projet)
        for (let k = 0; k < vPhotos.length; k += 1) {
          if (job.aborted) return;
          showUp(k / vPhotos.length, `Photo ${k + 1} sur ${vPhotos.length} : réduction et envoi…${api.demo ? ' (démo : rien ne part)' : ''}`);
          job.photos.push(await api.uploadPhoto(vPhotos[k]));
        }
        if (job.aborted) return;
        if (!file) {
          showUp(1, 'Mise en ligne…');
          await api.newVersion(manual || null, note, job.photos);
          job.photos = [];
          vDlg.close('ok');
          toast(api.demo ? `V${n} en ligne (démo).` : `V${n} en ligne : le client est prévenu par mail.`, true);
          await refresh(false);
          return;
        }
        if (api.demo) {
          // Démo : on simule l'envoi et la préparation (rien ne part)
          for (let i = 0; i <= 20 && !job.aborted; i += 1) { showUp(i / 20, `Envoi vers Bunny… ${i * 5} % (démo : rien ne part)`); await wait(70); }
          for (let i = 0; i <= 10 && !job.aborted; i += 1) { showUp(i / 10, `Bunny prépare la vidéo… ${i * 10} %`); await wait(90); }
          if (job.aborted) return;
          await api.newVersion('', note, job.photos);
        } else {
          showUp(0, 'Préparation de l\'envoi…');
          const t = await api.bunnyStart(`${S.client} · ${S.title} · V${n}`);
          job.guid = t.guid;
          if (job.aborted) { await abortJob(job); return; }
          await loadScript(TUS_JS);
          await new Promise((resolve, reject) => {
            const up = new window.tus.Upload(file, {
              endpoint: 'https://video.bunnycdn.com/tusupload',
              retryDelays: [0, 3000, 5000, 10000, 20000, 60000, 60000],
              storeFingerprintForResuming: false,
              headers: {
                AuthorizationSignature: t.signature,
                AuthorizationExpire: String(t.expire),
                VideoId: t.guid,
                LibraryId: String(t.library),
              },
              metadata: { filetype: file.type || 'video/mp4', title: `${S.title} · V${n}` },
              onProgress: (sent, total) => showUp(sent / total, `Envoi vers Bunny… ${Math.floor((sent / total) * 100)} % · ${size(sent)} sur ${size(total)}`),
              onSuccess: resolve,
              onError: reject,
            });
            job.upload = up;
            up.start();
          });
          if (job.aborted) return;
          upGuid.hidden = false;
          upGuid.textContent = `Identifiant Bunny : ${t.guid}. Si vous fermez cette fenêtre maintenant, la vidéo reste chez Bunny : il suffira de recoller cet identifiant.`;
          showUp(0, 'Bunny a reçu la vidéo et la prépare…');
          let fails = 0;
          for (;;) {
            await wait(4000);
            if (job.aborted) return;
            let st;
            try { st = await api.bunnyStatus(t.guid); fails = 0; } catch (e) {
              fails += 1;
              if (fails >= 5) throw e;
              continue;
            }
            if (st.status === 4) break;
            if (st.status === 5 || st.status === 6) throw new Error('Bunny n\'a pas pu lire ce fichier. Vérifiez l\'export (MP4 ou MOV), puis réessayez.');
            showUp(st.progress / 100, st.status <= 1 ? 'Bunny a reçu la vidéo et va la préparer…' : `Bunny prépare la vidéo… ${st.progress} %`);
          }
          showUp(1, 'Vidéo prête : mise en ligne…');
          await api.newVersion(t.guid, note, job.photos);
        }
        job.photos = [];
        vDlg.close('ok');
        toast(api.demo ? `V${n} en ligne (démo).` : `V${n} en ligne : le client est prévenu par mail.`, true);
        await refresh(false);
      } catch (e) {
        if (!job.aborted) {
          vErr.textContent = fr(e);
          upState.textContent = 'Envoi interrompu.';
          // Les photos déjà déposées ne servent à rien sans la version : on les efface
          if (job.photos.length && !api.demo) { try { await api.removePhotos(job.photos.map((x) => x.path)); } catch (err) { /* rien */ } }
        }
      } finally {
        if (upJob === job) upJob = null;
        setBusy(false);
      }
    }

    $('[data-new-version]').addEventListener('click', () => {
      resetDialog();
      vNote.value = roundsUsed() ? `Corrections du ${nth(roundsUsed())} tour` : 'Premier montage';
      vErr.textContent = '';
      vDlg.showModal();
    });
    vOk.addEventListener('click', async (e) => {
      e.preventDefault();
      if (upJob) return;
      const note = vNote.value.trim();
      if (picked) { uploadVersion(picked, note); return; }
      const v = bunnyId(vVideo.value);
      if (!v && !vPhotos.length) { vErr.textContent = 'Choisissez la vidéo, des photos, ou les deux (ou collez un identifiant Bunny).'; return; }
      if (v && resolveVideo(v).missing && !/^[0-9a-f-]{30,40}$/i.test(v)) { vErr.textContent = 'Ce n\'est ni un identifiant Bunny, ni une adresse de vidéo.'; return; }
      if (vPhotos.length) { uploadVersion(null, note, v); return; }
      const ok = await act(() => api.newVersion(v, note), 'Nouvelle version en ligne.');
      if (ok) { vDlg.close('ok'); await refresh(false); }
    });
    // Annuler (ou Échap) pendant un envoi : on demande avant de tout arrêter
    const confirmAbort = () => window.confirm('Interrompre l\'envoi ? Ce qui est déjà parti (vidéo chez Bunny, photos) sera supprimé.');
    $('[data-version-cancel]').addEventListener('click', async (e) => {
      if (!upJob) return;
      e.preventDefault();
      if (!confirmAbort()) return;
      const job = upJob;
      await abortJob(job);
      vDlg.close('cancel');
    });
    vDlg.addEventListener('cancel', (e) => { if (upJob) e.preventDefault(); });
    window.addEventListener('beforeunload', (e) => { if (upJob) { e.preventDefault(); e.returnValue = ''; } });
    // Entrée dans un champ d'une fenêtre : déclenche son action (sinon le navigateur
    // prend le premier bouton du formulaire, « Annuler » ou « Fermer »)
    const enterTo = (inputs, btn) => inputs.forEach((i) => i.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); btn.click(); }
    }));
    enterTo([vVideo, vNote], vOk);
    enterTo([$('[data-member-email]'), $('[data-member-name]')], $('[data-member-add]'));
    enterTo([$('[data-code-new]')], $('[data-code-set]'));
    $$('[data-contract]').forEach((b) => b.addEventListener('click', () => {
      const n = Math.max(Math.max(1, roundsUsed()), Math.min(20, S.roundsAllowed + Number(b.dataset.contract)));
      if (n !== S.roundsAllowed) act(() => api.setContract(n));
    }));

    /* Équipe : réglages (invités, code) */
    const sDlg = $('[data-settings-dlg]');
    function renderMembers() {
      $('[data-members]').replaceChildren(...S.members.map((m) => {
        const li = el('li');
        li.append(el('span', '', `${m.name ? `${m.name} · ` : ''}${m.email}`));
        const rm = el('button', 'link', 'Retirer');
        rm.type = 'button';
        rm.addEventListener('click', async () => {
          if (!window.confirm(`Retirer ${m.email} du projet ?`)) return;
          if (await act(() => api.removeMember(m.email), 'Accès retiré.')) renderMembers();
        });
        li.append(rm);
        return li;
      }));
    }
    // Les derniers mails du projet, et s'ils sont bien partis
    const MAIL_KIND = {
      version: 'Nouvelle version', invite: 'Invitation', round: 'Retours reçus (équipe)', round_receipt: 'Accusé de retours (client)',
      approve: 'Validation (équipe)', approve_receipt: 'Accusé de validation (client)', delivery: 'Livraison (client)',
    };
    async function renderMailLog() {
      const ul = $('[data-mail-log]');
      if (api.demo) { ul.replaceChildren(el('li', 'mlog__empty', 'Pas de mails dans la démo.')); return; }
      ul.replaceChildren(el('li', 'mlog__empty', 'Chargement…'));
      let rows = [];
      try { rows = await api.mailLog(); } catch (e) { ul.replaceChildren(el('li', 'mlog__empty', fr(e))); return; }
      if (!rows.length) { ul.replaceChildren(el('li', 'mlog__empty', 'Aucun mail pour l\'instant.')); return; }
      ul.replaceChildren(...rows.slice(0, 12).map((m) => {
        const li = el('li', 'mlog__row');
        const good = /^(envoyé|parti|en cours)$/.test(m.status);
        const st = el('span', `mlog__st${good ? '' : ' is-bad'}`, good ? m.status : '⚠ ' + m.status);
        if (m.can_resend && m.status !== 'en cours') {
          const re = el('button', 'link mlog__re', 'Renvoyer');
          re.type = 'button';
          re.addEventListener('click', async () => {
            const to = (m.recipients || []).join(', ');
            if (good && !window.confirm(`Ce mail est déjà parti. Le renvoyer à ${to} ?`)) return;
            re.disabled = true;
            try {
              await api.resendMail(m.id);
              toast(`Mail renvoyé à ${to}.`, true);
              setTimeout(renderMailLog, 2500);
            } catch (e) {
              toast(fr(e));
              re.disabled = false;
            }
          });
          st.append(' ', re);
        }
        const d = new Date(m.sent_at);
        li.append(
          el('span', 'mlog__at', `${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`),
          el('span', 'mlog__what', `${MAIL_KIND[m.kind] || m.kind} → ${(m.recipients || []).join(', ') || '—'}`),
          st,
        );
        return li;
      }));
    }
    $('[data-settings]').addEventListener('click', () => { renderMembers(); renderMailLog(); sDlg.showModal(); });
    $('[data-member-add]').addEventListener('click', async () => {
      if (api.demo) { toast('Pas d\'invitation dans la démo.'); return; }
      const email = $('[data-member-email]').value.trim().toLowerCase();
      const name = $('[data-member-name]').value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { toast('Email invalide.'); return; }
      const msg = api.demo ? `${email} est invité.`
        : latestN() ? `${email} est invité : un mail d'invitation lui est envoyé.`
          : `${email} est invité : il recevra un mail dès que la V1 sera en ligne.`;
      if (await act(() => api.addMember(email, name), msg)) {
        $('[data-member-email]').value = '';
        $('[data-member-name]').value = '';
        renderMembers();
        setTimeout(renderMailLog, 1500);
      }
    });
    $('[data-project-delete]').addEventListener('click', async () => {
      if (api.demo) { toast('Pas de suppression dans la démo.'); return; }
      const typed = window.prompt(`Supprimer « ${S.title} » avec ses versions, ses commentaires et ses tours ? C'est définitif (les vidéos restent sur Bunny).\n\nTapez SUPPRIMER pour confirmer.`);
      if (typed === null) return;
      if (typed.trim().toUpperCase() !== 'SUPPRIMER') { toast('Rien n\'a été supprimé.'); return; }
      if (await act(() => api.deleteProject())) location.href = '?projets';
    });
    $('[data-code-set]').addEventListener('click', async () => {
      if (api.demo) { toast('Le code ne change pas dans la démo.'); return; }
      const code = $('[data-code-new]').value.trim();
      if (code.length < 6) { toast('Le code doit faire au moins 6 caractères.'); return; }
      if (await act(() => api.setCode(code), 'Code changé. Pensez à le donner au client.')) $('[data-code-new]').value = '';
    });

    /* Versions, filtres */
    $('[data-version]').addEventListener('change', async (e) => {
      curV = Number(e.target.value);
      activeId = null;
      shownInk = null;
      pendingInk = [];
      mediaV = -1;
      await loadVersion();
      render();
    });
    $$('[data-filter]').forEach((b) => b.addEventListener('click', () => {
      filter = b.dataset.filter;
      $$('[data-filter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      renderList();
    }));

    /* Démo : point de vue, remise à zéro */
    $$('[data-role]').forEach((b) => b.addEventListener('click', () => {
      if (!api.demo) return;
      api.setRole(b.dataset.role);
      editingId = null;
      replyingId = null;
      refresh();
    }));
    $('[data-demo-reset]').addEventListener('click', () => {
      if (!window.confirm('Remettre la démo à zéro ?')) return;
      api.reset();
      activeId = null;
      pendingInk = [];
      shownInk = null;
      refresh(false);
    });

    /* ------------------------------ Affichage ------------------------------ */
    function renderHeader() {
      $('[data-client]').textContent = S.client;
      $('[data-title]').textContent = S.title;
      document.title = `${S.title} — Espace client BORDZZ`;
      const sel = $('[data-version]');
      sel.disabled = !S.versions.length;
      sel.replaceChildren(...(S.versions.length ? S.versions : [{ n: 0, at: null }]).map((v) => {
        const o = el('option', '', v.n ? `V${v.n} · ${day(v.at)}${v.n === latestN() ? ' · en cours' : ''}` : 'Aucune version');
        o.value = String(v.n);
        o.selected = v.n === curV;
        return o;
      }));
      const used = roundsUsed();
      const boxes = [];
      for (let i = 0; i < Math.max(S.roundsAllowed, used); i += 1) {
        const b = el('i', i < used ? 'is-used' : '');
        if (i >= S.roundsAllowed) b.classList.add('is-extra');
        boxes.push(b);
      }
      $('[data-rounds-boxes]').replaceChildren(...boxes);
      $('[data-rounds-text]').textContent = `${used} utilisé${used > 1 ? 's' : ''} sur ${S.roundsAllowed}`;
      $$('[data-role]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.role === role())));
      $('[data-contract-n]').textContent = String(S.roundsAllowed);
      if (api.demo) $('[data-demo-code]').textContent = api.code();
    }

    function renderStatus() {
      const st = $('[data-status]');
      const l = latest();
      let text = '';
      let tone = '';
      if (!l) {
        text = role() === 'team' ? 'Aucune version en ligne · mettez le premier montage en ligne' : 'Le premier montage est en préparation';
        tone = role() === 'team' ? 'wait' : '';
      } else if (role() === 'team') {
        const open = ofVersion(curV).filter((c) => c.role === 'client' && c.state === 'sent' && !c.resolved).length;
        const r = roundOn(l.n);
        if (S.approved && S.delivery) { text = `V${S.approved.v} validée et livrée le ${day(S.delivery.at)}`; tone = 'ok'; }
        else if (S.approved) { text = `V${S.approved.v} validée par le client le ${day(S.approved.at)} · à livrer : collez le lien des fichiers finaux à droite`; tone = 'wait'; }
        else if (r) { text = `Retours du ${nth(r.n)} tour reçus le ${day(r.at)} · ${open ? `${plural(open, 'commentaire', 'commentaires')} à traiter, puis mettez la V${l.n + 1} en ligne` : `tout est traité : mettez la V${l.n + 1} en ligne`}`; tone = 'wait'; }
        else { text = `V${l.n} en ligne depuis le ${day(l.at)} · en attente des retours du client`; }
      } else {
        const s = clientState();
        if (s === 'approved') { text = S.delivery ? `V${S.approved.v} validée · vos fichiers finaux sont prêts` : `V${S.approved.v} validée le ${day(S.approved.at)} · l'équipe prépare vos fichiers finaux`; tone = 'ok'; }
        else if (s === 'old') { text = `Vous regardez la V${curV} · la version en cours est la V${l.n}`; }
        else if (s === 'waiting') { text = `Retours envoyés le ${day(roundOn(l.n).at)} · on prépare la V${l.n + 1}`; }
        else if (s === 'exhausted') { text = `Les ${S.roundsAllowed} tours de retours prévus sont utilisés · il reste à valider la V${l.n}`; tone = 'wait'; }
        else { text = `V${l.n} en ligne${l.note ? ` · « ${l.note} »` : ''} · à vous : commentez, puis envoyez vos retours`; tone = 'wait'; }
      }
      st.textContent = text;
      st.dataset.tone = tone;
    }

    function renderCompose() {
      const showIt = canComment();
      compose.hidden = !showIt;
      const s = clientState();
      locked.hidden = showIt || role() === 'team' || s === 'none';
      if (!showIt && inkMode) setInkMode(false);
      if (showIt) {
        composeText.placeholder = role() === 'team' ? 'Une note pour le client à cet endroit…' : 'Ce qu\'il faut changer à cet endroit…';
        return;
      }
      const l = latest();
      const acts = $('[data-locked-actions]');
      const p = $('[data-locked-text]');
      acts.replaceChildren();
      if (s === 'approved' && S.delivery) {
        p.textContent = `Vous avez validé la V${S.approved.v} le ${day(S.approved.at)}. Vos fichiers finaux sont prêts : téléchargez-les et enregistrez-les chez vous, le lien peut expirer au bout de quelques jours.`;
        const a = el('a', 'btn btn--rec', 'Télécharger les fichiers finaux');
        a.href = S.delivery.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        acts.append(a);
      } else if (s === 'approved') {
        const v = version(S.approved.v);
        p.textContent = `Vous avez validé la V${S.approved.v} le ${day(S.approved.at)}. Merci ! L'équipe prépare vos fichiers finaux : vous recevrez un mail avec le lien de téléchargement.`;
        if (v && v.src && !v.hls) {
          const a = el('a', 'btn', 'Télécharger la version validée');
          a.href = v.src;
          a.setAttribute('download', '');
          acts.append(a);
        }
      } else if (s === 'old') {
        p.textContent = `C'est une ancienne version : les commentaires se font sur la V${l.n}.`;
        const b = el('button', 'btn btn--ghost', `Aller à la V${l.n}`);
        b.type = 'button';
        b.addEventListener('click', async () => { curV = l.n; await loadVersion(); render(); });
        acts.append(b);
      } else if (s === 'waiting') {
        const r = roundOn(l.n);
        p.textContent = `Vos retours du ${nth(r.n)} tour sont partis le ${day(r.at)}. On prépare la V${l.n + 1} : vous la retrouverez ici dès qu'elle est en ligne.`;
      } else if (s === 'exhausted') {
        p.textContent = `Vous avez utilisé les ${S.roundsAllowed} tours de retours prévus au contrat : il ne reste plus qu'à valider cette version.`;
        const b = el('button', 'btn', `Valider la V${l.n}`);
        b.type = 'button';
        b.addEventListener('click', () => $('[data-approve]').click());
        acts.append(b);
      }
    }

    function renderTeamRound() {
      const box = $('[data-team-round]');
      const r = latest() ? roundOn(latestN()) : null;
      box.replaceChildren();
      let line = '';
      let undo = null;
      if (S.approved) {
        const by = S.approved.by;
        line = `V${S.approved.v} validée${by && by.email ? ` par ${by.name} (${by.email})` : ''} le ${day(S.approved.at)} à ${hour(S.approved.at)}.`;
        undo = el('button', 'link', 'Annuler la validation');
        undo.addEventListener('click', () => ask({
          title: 'Annuler la validation ?',
          text: 'La version redevient « à valider » côté client. À utiliser si la validation ne vient pas du client.',
          ok: 'Annuler la validation',
          action: () => api.cancelApproval(),
        }).then((d) => d && refresh()));
      } else if (r) {
        line = `${nth(r.n)} tour envoyé${r.by && r.by.email ? ` par ${r.by.name} (${r.by.email})` : ''} le ${day(r.at)} à ${hour(r.at)}.`;
        undo = el('button', 'link', 'Annuler ce tour');
        undo.addEventListener('click', () => ask({
          title: 'Annuler ce tour ?',
          text: `Les commentaires du ${nth(r.n)} tour sont supprimés et le client récupère ce tour. À utiliser si l'envoi ne vient pas du client, ou s'il s'est trompé.`,
          ok: 'Annuler le tour',
          action: () => api.cancelRound(r.n),
        }).then((d) => d && refresh()));
      }
      if (undo) undo.type = 'button';
      box.hidden = !line;
      if (line) box.append(document.createTextNode(line), document.createElement('br'), undo);
    }

    // Équipe : livrer (après la validation)
    const deliverForm = $('[data-deliver]');
    const deliverUrl = $('[data-deliver-url]');
    function renderDeliver() {
      const show = role() === 'team' && !!S.approved;
      deliverForm.hidden = !show;
      if (!show) return;
      if (document.activeElement !== deliverUrl) deliverUrl.value = S.delivery ? S.delivery.url : '';
      $('[data-deliver-btn]').textContent = S.delivery ? 'Changer le lien et prévenir le client' : 'Livrer au client';
      $('[data-deliver-btn]').className = S.delivery ? 'btn btn--ghost' : 'btn btn--rec';
    }

    // Équipe : la carte « Prochaine étape », qui dit quoi faire maintenant sur ce projet
    function renderNext() {
      const l = latest();
      const r = l ? roundOn(l.n) : null;
      let title;
      let text;
      let tone = '';
      if (S.approved && S.delivery) {
        title = 'Projet livré';
        text = `Le client a reçu le lien des fichiers finaux le ${day(S.delivery.at)} à ${hour(S.delivery.at)}, et le retrouve dans son espace.`;
        tone = 'ok';
      } else if (S.approved) {
        title = `Livrer la V${S.approved.v}`;
        text = 'Le client l\'a validée. Collez le lien des fichiers finaux (WeTransfer, Drive…) : il le reçoit par mail et le retrouve dans son espace.';
        tone = 'wait';
      } else if (!l) {
        title = 'Mettre en ligne le premier montage';
        text = `Le client (${plural(S.members.length, 'personne invitée', 'personnes invitées')}) reçoit un mail dès qu'il est en ligne.`;
        tone = 'wait';
      } else if (r) {
        const open = ofVersion(l.n).filter((c) => c.role === 'client' && c.state === 'sent' && !c.resolved).length;
        title = open ? `Traiter ${plural(open, 'retour', 'retours')}` : `Mettre en ligne la V${l.n + 1}`;
        text = open
          ? `Le client a envoyé son ${nth(r.n)} tour le ${day(r.at)}. Cochez « résolu » sur chaque retour une fois fait, puis mettez la V${l.n + 1} en ligne.`
          : `Tous les retours du ${nth(r.n)} tour sont traités : il reste à mettre la V${l.n + 1} en ligne.`;
        tone = 'wait';
      } else {
        const left = S.roundsAllowed - roundsUsed();
        title = 'Au client de jouer';
        text = `La V${l.n} est en ligne depuis le ${day(l.at)}. ${left > 0 ? `Il lui reste ${plural(left, 'tour', 'tours')} de retours sur ${S.roundsAllowed}, ou il valide.` : 'Ses tours de retours sont utilisés : il lui reste à valider.'} Rien à faire de votre côté.`;
      }
      $('[data-next]').dataset.tone = tone;
      $('[data-next-title]').textContent = title;
      $('[data-next-text]').textContent = text;
      const nv = $('[data-new-version]');
      nv.textContent = !l ? 'Mettre en ligne le premier montage' : `Mettre en ligne la V${l.n + 1}`;
      nv.className = !l || (r && !S.approved) ? 'btn btn--rec' : 'btn btn--ghost';
      const ql = $('[data-quote-link]');
      ql.hidden = !S.quote;
      if (S.quote) { ql.href = `?devis=${S.quote.id}`; ql.textContent = `Devis ${S.quote.number}`; }
    }
    deliverForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = deliverUrl.value.trim();
      if (!/^https:\/\/[^\s<>"]+$/i.test(url)) { toast('Collez le lien complet, qui commence par https://'); deliverUrl.focus(); return; }
      if (S.delivery && url === S.delivery.url && !window.confirm('C\'est le même lien : le renvoyer au client ?')) return;
      const done = await ask({
        title: 'Livrer au client ?',
        text: api.demo
          ? `Dans la démo, rien n'est envoyé : le lien apparaît juste côté client. Lien : ${url}`
          : `Les personnes du client reçoivent un mail avec ce lien, et le retrouvent dans leur espace. Lien : ${url}`,
        ok: 'Envoyer le lien',
        action: () => api.setDelivery(url),
      });
      if (done) { deliverUrl.blur(); toast(api.demo ? 'Livré (démo).' : 'Livré : le client a reçu le lien par mail.', true); refresh(); }
    });

    function renderFoot() {
      renderDeliver();
      const client = role() === 'client';
      const s = clientState();
      $('[data-foot-client]').hidden = !client;
      $('[data-foot-team]').hidden = client;
      $('[data-me]').textContent = `Compte : ${api.me.name} · ${api.me.email}`;
      $('[data-new-version]').textContent = latest() ? 'Mettre en ligne une nouvelle version' : 'Mettre en ligne le premier montage';
      if (!client) { renderTeamRound(); renderNext(); return; }
      const k = drafts().length;
      const n = roundsUsed() + 1;
      const send = $('[data-send]');
      send.hidden = s !== 'open';
      send.disabled = !k;
      send.textContent = `Envoyer mes retours${k ? ` (${k})` : ''} · tour ${n} sur ${S.roundsAllowed}`;
      const ap = $('[data-approve]');
      ap.hidden = !(s === 'open' || s === 'exhausted');
      ap.textContent = `Valider la V${latestN()}`;
      const note = $('[data-send-note]');
      if (s === 'open') note.textContent = k
        ? 'Vos commentaires restent en brouillon, modifiables, tant que vous ne les envoyez pas. Un tour = un envoi.'
        : isPhotoOnly(curV)
          ? 'Choisissez une photo, puis écrivez ce qu\'il faut changer (vous pouvez dessiner dessus). Rien ne part avant que vous cliquiez sur « Envoyer ».'
          : `Mettez la vidéo en pause là où vous voulez un changement et écrivez-le${photosOf(curV).length ? ' ; pour une photo, choisissez-la sous le lecteur' : ''}. Rien ne part avant que vous cliquiez sur « Envoyer ».`;
      else if (s === 'waiting') note.textContent = 'Vos retours sont partis : la nouvelle version apparaîtra ici.';
      else if (s === 'approved') note.textContent = S.delivery
        ? 'Vos fichiers finaux sont prêts : le bouton de téléchargement est sous la vidéo.'
        : 'Version validée, merci ! L\'équipe prépare vos fichiers finaux.';
      else if (s === 'old') note.textContent = `Vous regardez une ancienne version : la version en cours est la V${latestN()}.`;
      else if (s === 'none') note.textContent = 'Le premier montage arrive bientôt : vous serez prévenu par mail.';
      else note.textContent = '';
    }

    function commentItem(c) {
      const li = el('li', `cmt cmt--${c.state}${c.role === 'team' ? ' cmt--team' : ''}${c.resolved ? ' is-done' : ''}`);
      li.dataset.id = c.id;
      const h = el('div', 'cmt__head');
      const tcb = el('button', 'cmt__tc', where(c));
      tcb.type = 'button';
      tcb.setAttribute('aria-label', `Aller à : ${where(c)}`);
      tcb.addEventListener('click', () => goTo(c, false));
      const who = el('span', 'cmt__who', c.who || '—');
      who.append(el('small', '', c.role === 'team' ? ' · BORDZZ' : ` · ${S.client}`));
      let badge;
      if (c.resolved) badge = el('span', 'cmt__badge cmt__badge--done', 'Résolu ✓');
      else if (c.state === 'draft') badge = el('span', 'cmt__badge cmt__badge--draft', 'Brouillon');
      else if (c.role === 'team') badge = el('span', 'cmt__badge', 'Note de l\'équipe');
      else badge = el('span', 'cmt__badge', c.round ? `${nth(c.round)} tour` : 'Envoyé');
      h.append(tcb, who, badge);
      li.append(h);

      if (editingId === c.id) {
        const ta = el('textarea', 'cmt__edit');
        ta.value = c.text;
        ta.maxLength = 4000;
        const acts = el('div', 'cmt__actions');
        const save = el('button', 'link', 'Enregistrer');
        save.type = 'button';
        save.addEventListener('click', async () => {
          const v = ta.value.trim();
          if (v && await act(() => api.editComment(c.id, v))) { editingId = null; renderList(); }
        });
        const cancel = el('button', 'link', 'Annuler');
        cancel.type = 'button';
        cancel.addEventListener('click', () => { editingId = null; renderList(); });
        acts.append(save, cancel);
        li.append(ta, acts);
        requestAnimationFrame(() => ta.focus());
      } else {
        li.append(el('p', 'cmt__text', c.text));
      }
      if (Array.isArray(c.ink) && c.ink.length) {
        const ink = el('button', 'cmt__ink link', '✎ Voir le dessin');
        ink.type = 'button';
        ink.addEventListener('click', () => goTo(c, false));
        li.append(ink);
      }
      if (c.replies && c.replies.length) {
        const ol = el('ol', 'cmt__replies');
        c.replies.forEach((r) => {
          const ri = el('li');
          ri.append(el('b', '', `${r.who || '—'}${r.role === 'team' ? ' · BORDZZ' : ''}`), el('p', '', r.text));
          ol.append(ri);
        });
        li.append(ol);
      }

      const acts = el('div', 'cmt__actions');
      const mine = c.state === 'draft' && role() === 'client' && c.email === api.me.email && editingId !== c.id;
      if (mine && clientState() === 'open') {
        const edit = el('button', 'link', 'Modifier');
        edit.type = 'button';
        edit.addEventListener('click', () => { editingId = c.id; renderList(); });
        const del = el('button', 'link', 'Supprimer');
        del.type = 'button';
        del.addEventListener('click', () => { if (window.confirm('Supprimer ce brouillon ?')) act(() => api.deleteComment(c.id)); });
        acts.append(edit, del);
      }
      if (role() === 'team' && c.state === 'sent') {
        const rep = el('button', 'link', 'Répondre');
        rep.type = 'button';
        rep.addEventListener('click', () => { replyingId = replyingId === c.id ? null : c.id; renderList(); });
        acts.append(rep);
        if (c.role === 'client') {
          const res = el('button', 'link', c.resolved ? 'Rouvrir' : 'Marquer comme résolu');
          res.type = 'button';
          res.addEventListener('click', () => act(() => api.setResolved(c.id, !c.resolved)));
          acts.append(res);
        } else {
          const del = el('button', 'link', 'Supprimer');
          del.type = 'button';
          del.addEventListener('click', () => { if (window.confirm('Supprimer cette note ?')) act(() => api.deleteComment(c.id)); });
          acts.append(del);
        }
      }
      if (acts.childNodes.length) li.append(acts);

      if (replyingId === c.id) {
        const f = el('form', 'reply');
        const inp = el('input');
        inp.type = 'text';
        inp.maxLength = 4000;
        inp.placeholder = 'Votre réponse…';
        inp.setAttribute('aria-label', 'Votre réponse');
        const b = el('button', 'btn', 'Envoyer');
        b.type = 'submit';
        f.append(inp, b);
        f.addEventListener('submit', async (e) => {
          e.preventDefault();
          const v = inp.value.trim();
          if (v && await act(() => api.reply(c.id, v))) { replyingId = null; renderList(); }
        });
        li.append(f);
        requestAnimationFrame(() => inp.focus());
      }
      return li;
    }

    function renderList() {
      const all = ofVersion(curV);
      const shown = all.filter((c) => (filter === 'open' ? !c.resolved : filter === 'done' ? c.resolved : true));
      $('[data-count]').textContent = String(all.length);
      list.replaceChildren(...shown.map(commentItem));
      const empty = $('[data-empty]');
      empty.hidden = shown.length > 0;
      if (!shown.length) {
        if (all.length) empty.textContent = 'Aucun commentaire dans ce filtre.';
        else if (canComment()) empty.textContent = role() === 'team'
          ? 'Aucun commentaire sur cette version. Vos notes s\'affichent ici, épinglées à leur timecode.'
          : isPhotoOnly(curV)
            ? 'Aucun commentaire sur cette version pour l\'instant. Choisissez une photo, et écrivez ce qu\'il faut changer sous l\'image.'
            : 'Aucun commentaire sur cette version pour l\'instant. Mettez la vidéo en pause là où vous voulez un changement, et écrivez-le sous le lecteur.';
        else empty.textContent = 'Aucun commentaire sur cette version.';
      }
      lastActive = null;
      tick();
    }

    function render() {
      renderHeader();
      renderStatus();
      renderCompose();
      renderFoot();
      renderList();
      renderMarks();
      renderMedia();
    }

    /* ------------------------------ Démarrage ------------------------------ */
    let reloadTimer = 0;
    api.subscribe(() => {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => { if (!busy) refresh(true, true); }, 400);
    });
    window.addEventListener('focus', () => { if (!api.demo && !busy) refresh(true, true); });
    refresh(false).then(sizeCanvas);
  }

  /* ======================================================================
     CONNEXION
     ====================================================================== */
  function startLogin(sb, hashError) {
    show('login');
    const form = $('[data-login-form]');
    const email = $('[data-login-email]');
    const passWrap = $('[data-login-pass-wrap]');
    const pass = $('[data-login-pass]');
    const submit = $('[data-login-submit]');
    const modeBtn = $('[data-login-mode]');
    const otpForm = $('[data-otp-form]');
    let mode = 'link';
    if (hashError) toast(fr(hashError));

    // Entrée de l'équipe (bordzz.fr/espace/?equipe) : même connexion, présentée pour l'équipe
    const teamGate = new URLSearchParams(location.search).has('equipe');
    if (teamGate) {
      document.title = 'Espace équipe · BORDZZ';
      $('[data-gate-title]').textContent = 'Espace équipe';
      $('[data-gate-lead]').textContent = 'Projets, versions et retours des clients.';
      $('[data-gate-note]').textContent = 'Réservé à l\'équipe BORDZZ : connectez-vous avec l\'email enregistré dans l\'équipe. Les clients passent par bordzz.fr/espace/.';
      $('[data-gate-team]').hidden = true;
    }
    modeBtn.addEventListener('click', () => {
      mode = mode === 'link' ? 'password' : 'link';
      passWrap.hidden = mode !== 'password';
      pass.required = mode === 'password';
      submit.textContent = mode === 'password' ? 'Se connecter' : 'Recevoir mon lien de connexion';
      modeBtn.textContent = mode === 'password' ? 'Recevoir plutôt un lien par mail' : 'Se connecter avec un mot de passe';
      (mode === 'password' ? pass : email).focus();
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const addr = email.value.trim().toLowerCase();
      if (!addr) return;
      submit.disabled = true;
      try {
        if (mode === 'password') {
          const { error } = await sb.auth.signInWithPassword({ email: addr, password: pass.value });
          if (error) throw error;
          location.reload();
          return;
        }
        const { error } = await sb.auth.signInWithOtp({
          email: addr,
          options: { emailRedirectTo: location.href.split('#')[0], shouldCreateUser: true },
        });
        if (error) throw error;
        form.hidden = true;
        otpForm.hidden = false;
        $('[data-otp-sent]').textContent = `Un mail vient de partir à ${addr}, avec un lien et un code. Ouvrez le lien sur cet appareil, ou entrez le code ici (pensez aux courriers indésirables).`;
        otpForm.dataset.email = addr;
        $('[data-otp-code]').focus();
      } catch (err) {
        toast(fr(err));
      } finally {
        submit.disabled = false;
      }
    });

    otpForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const token = $('[data-otp-code]').value.replace(/\s/g, '');
      if (!token) return;
      const { error } = await sb.auth.verifyOtp({ email: otpForm.dataset.email, token, type: 'email' });
      if (error) { toast(fr(error)); return; }
      location.reload();
    });
    $('[data-otp-back]').addEventListener('click', () => {
      otpForm.hidden = true;
      form.hidden = false;
      email.focus();
    });
    if (teamGate) modeBtn.click(); // l'équipe se connecte d'abord par mot de passe
    email.focus();
  }

  /* ======================================================================
     PROJETS
     ====================================================================== */
  async function startHub(sb, me) {
    show('projects');
    $('[data-me-email]').textContent = `${me.name} · ${me.email}${me.role === 'team' ? ' · équipe BORDZZ' : ''}`;
    if (me.role === 'team') { $('[data-hub-kicker]').textContent = 'Espace équipe'; document.title = 'Espace équipe · BORDZZ'; }
    const [p, v, r] = await Promise.all([
      sb.from('projects').select('id,title,client_name,rounds_allowed,approved_version,delivered_at,created_at').order('created_at', { ascending: false }),
      sb.from('versions').select('project_id,n,created_at'),
      sb.from('rounds').select('project_id,version_n,sent_at').is('cancelled_at', null),
    ]);
    if (p.error || v.error || r.error) { toast(fr(p.error || v.error || r.error)); return; }
    const projects = p.data;
    if (me.role === 'client' && projects.length === 1) {
      location.replace(`?p=${projects[0].id}`);
      return;
    }
    const team = me.role === 'team';
    const status = (proj) => {
      const vers = v.data.filter((x) => x.project_id === proj.id);
      const last = vers.reduce((m, x) => Math.max(m, x.n), 0);
      const rounds = r.data.filter((x) => x.project_id === proj.id);
      const waiting = rounds.some((x) => x.version_n === last);
      if (proj.approved_version && proj.delivered_at) return [team ? `V${proj.approved_version} livrée` : `V${proj.approved_version} validée · fichiers prêts`, 'ok'];
      if (proj.approved_version) return [team ? `V${proj.approved_version} validée · à livrer` : `V${proj.approved_version} validée · fichiers en préparation`, team ? 'wait' : 'ok'];
      if (!last) return [team ? 'Premier montage à mettre en ligne' : 'Premier montage en préparation', team ? 'wait' : ''];
      if (waiting) return [team ? `Retours reçus sur la V${last} · à traiter` : `Retours envoyés · V${last + 1} en préparation`, team ? 'wait' : ''];
      if (rounds.length >= proj.rounds_allowed) return [team ? `V${last} · le client doit valider` : `V${last} à valider`, team ? '' : 'wait'];
      return [team ? `V${last} en ligne · en attente du client` : `V${last} à regarder`, team ? '' : 'wait'];
    };
    $('[data-projects]').replaceChildren(...projects.map((proj) => {
      const li = el('li');
      const a = el('a', 'pcard');
      a.href = `?p=${proj.id}`;
      const t = el('span');
      t.append(el('span', 'pcard__client', proj.client_name), el('span', 'pcard__title', proj.title));
      const [label, tone] = status(proj);
      const st = el('span', 'pcard__status', label);
      if (tone) st.dataset.tone = tone;
      a.append(t, st, el('span', 'pcard__go', '→'));
      li.append(a);
      return li;
    }));
    $('[data-projects-empty]').hidden = projects.length > 0 || team;

  }

  /* ======================================================================
     ESPACE ÉQUIPE : le menu (le même partout), « À faire », les projets,
     les demandes reçues par le formulaire du site
     ====================================================================== */
  function mountNav(active, me) {
    const nav = $('[data-tnav]');
    nav.hidden = false;
    document.body.classList.add('is-team');
    $$('[data-tnav-item]', nav).forEach((a) => {
      if (a.dataset.tnavItem === active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    $('[data-tnav-me]', nav).textContent = (me && me.name) || '';
  }
  // Les pastilles du menu : ce qui attend l'équipe, et les demandes pas encore traitées
  function navCounts(T) {
    const set = (k, n) => {
      const b = $(`[data-tnav-count="${k}"]`);
      b.hidden = !n;
      b.textContent = String(n);
    };
    set('today', teamTasks(T).todo.length);
    set('demandes', T.requests.filter(rqOpen).length);
    tkBadge(T.tasks, T.me);
    set('calendrier', calAhead(T, 1).filter((x) => x.kind !== 'indispo').length);
  }
  // Pastille « Tâches » : mes cartes à faire ou en cours
  function tkBadge(tasks, name) {
    const n = (tasks || []).filter((t) => ['todo', 'doing'].includes(t.status) && name && t.assignee === name).length;
    const b = $('[data-tnav-count="taches"]');
    b.hidden = !n;
    b.textContent = String(n);
  }

  // Tout ce qu'il faut pour savoir où en est chaque chose (quelques lignes par projet, devis, facture)
  async function teamLoad(sb, me) {
    const q = async (p, soft) => {
      const { data, error } = await p;
      if (error) { if (soft) return []; throw new Error(fr(error)); }
      return data || [];
    };
    const [projects, versions, rounds, quotes, invoices, requests, tasks, events] = await Promise.all([
      q(sb.from('projects').select('id,title,client_name,rounds_allowed,approved_version,approved_at,delivered_at,created_at').order('created_at', { ascending: false })),
      q(sb.from('versions').select('project_id,n,created_at')),
      q(sb.from('rounds').select('project_id,n,version_n,sent_at').is('cancelled_at', null)),
      q(sb.from('quotes').select('id,number,status,title,client,totals,sent_at,reminded_at,updated_at,accepted_at,created_at,messages,project_id,view_count,event_date,event_end,event_place'), true),
      q(sb.from('invoices').select('id,number,quote_id,kind,total,due,paid_at,cancelled_at'), true),
      q(sb.from('contact_requests').select('*').order('at', { ascending: false }).limit(300), true),
      q(sb.from('team_tasks').select('id,title,status,assignee,due').neq('status', 'done'), true),
      q(sb.from('team_events').select('*'), true),
    ]);
    return { projects, versions, rounds, quotes, invoices, requests, tasks, events, me: (me && me.name) || '' };
  }

  const RQ_KIND = { aftermovie: 'Aftermovie', clip: 'Clip', festival: 'Festival', concert: 'Concert', sport: 'Sport', autre: 'Autre' };
  const rqOpen = (r) => !r.handled_at;
  const excerpt = (t, n = 140) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };

  // Où en est un projet, et à qui de jouer
  function projState(p, T) {
    const vers = T.versions.filter((v) => v.project_id === p.id);
    const lastV = vers.reduce((m, v) => (!m || v.n > m.n ? v : m), null);
    const last = lastV ? lastV.n : 0;
    const rs = T.rounds.filter((r) => r.project_id === p.id);
    const round = rs.find((r) => r.version_n === last) || null;
    const base = { last, lastV, round, used: rs.length };
    if (p.approved_version && p.delivered_at) return { ...base, stage: 'done', label: `V${p.approved_version} livrée le ${day(p.delivered_at)}`, tone: 'ok' };
    if (p.approved_version) return { ...base, stage: 'deliver', label: `V${p.approved_version} validée · à livrer`, tone: 'wait' };
    if (!last) return { ...base, stage: 'first', label: 'Premier montage à mettre en ligne', tone: 'wait' };
    if (round) return { ...base, stage: 'feedback', label: `Retours reçus · V${last + 1} à préparer`, tone: 'wait' };
    const left = p.rounds_allowed - rs.length;
    return { ...base, stage: 'client', label: left > 0 ? `V${last} en ligne · ${plural(left, 'tour restant', 'tours restants')}` : `V${last} en ligne · à valider`, tone: '' };
  }

  // Ce qui attend l'équipe (todo), et ce qui attend les clients (wait)
  function teamTasks(T) {
    const todo = [];
    const wait = [];
    const who = (c) => (c && (c.org || c.name)) || 'Sans client';
    const today = dvToday();
    T.requests.filter(rqOpen).forEach((r) => todo.push({
      tag: 'Demande', hot: true, at: r.at, href: `?demandes#d${r.id}`, cta: 'Répondre',
      title: r.name, sub: [RQ_KIND[r.kind], r.event_date, r.place].filter(Boolean).join(' · '), text: excerpt(r.message),
    }));
    (T.tasks || []).filter((t) => t.status !== 'done' && t.due && t.due <= today && (!t.assignee || t.assignee === T.me)).forEach((t) => todo.push({
      tag: 'Tâche', hot: t.due < today, at: t.due, href: `?taches#t${t.id}`, cta: 'Ouvrir', title: t.title,
      sub: t.assignee ? `pour ${t.assignee}` : 'pour personne en particulier',
      text: t.due < today ? `En retard : c'était pour le ${dvDate(t.due)}.` : 'À faire aujourd\'hui.',
    }));
    T.projects.forEach((p) => {
      const s = projState(p, T);
      const base = { tag: 'Projet', title: p.title, sub: p.client_name, href: `?p=${p.id}` };
      if (s.stage === 'first') todo.push({ ...base, at: p.created_at, text: 'Aucune version en ligne : mettez le premier montage.', cta: 'Mettre en ligne' });
      else if (s.stage === 'feedback') todo.push({ ...base, hot: true, at: s.round.sent_at, text: `Retours du ${nth(s.round.n)} tour reçus le ${day(s.round.sent_at)} : traitez-les, puis mettez la V${s.last + 1} en ligne.`, cta: 'Voir les retours' });
      else if (s.stage === 'deliver') todo.push({ ...base, hot: true, at: p.approved_at, text: `V${p.approved_version} validée le ${day(p.approved_at)} : envoyez le lien des fichiers finaux.`, cta: 'Livrer' });
      else if (s.stage === 'client') wait.push({ ...base, at: s.lastV.created_at, text: `V${s.last} en ligne depuis le ${day(s.lastV.created_at)} · ${plural(Math.max(0, p.rounds_allowed - s.used), 'tour restant', 'tours restants')}` });
    });
    T.quotes.forEach((q) => {
      const base = { tag: 'Devis', title: `${q.number} · ${q.title || 'Sans titre'}`, sub: who(q.client), href: `?devis=${q.id}` };
      const live = T.invoices.filter((i) => i.quote_id === q.id && i.kind !== 'avoir' && !i.cancelled_at);
      const asked = (q.messages || []).filter((m) => m.from === 'client').pop();
      const pending = ['sent', 'viewed'].includes(q.status);
      const total = eur0(q.totals && q.totals.total);
      if (asked && ['sent', 'viewed', 'expired'].includes(q.status) && new Date(asked.at) > new Date(q.updated_at) - 1000) {
        todo.push({ ...base, hot: true, at: asked.at, text: `Le client demande une modification : « ${excerpt(asked.text, 100)} »`, cta: 'Lire' });
      } else if (pending && q.sent_at && Date.now() - new Date(q.sent_at) > 7 * 864e5 && (!q.reminded_at || Date.now() - new Date(q.reminded_at) > 7 * 864e5)) {
        todo.push({ ...base, at: q.sent_at, text: `${total} · envoyé le ${day(q.sent_at)}, ${q.view_count ? `ouvert ${plural(q.view_count, 'fois', 'fois')}` : 'jamais ouvert'}, sans réponse.`, cta: 'Relancer' });
      } else if (pending) {
        wait.push({ ...base, at: q.sent_at, text: `${total} · envoyé le ${day(q.sent_at)} · ${q.view_count ? `vu ${plural(q.view_count, 'fois', 'fois')}` : 'pas encore ouvert'}` });
      }
      if (q.status === 'draft' && Date.now() - new Date(q.updated_at || q.created_at) > 864e5) {
        todo.push({ ...base, soft: true, at: q.updated_at || q.created_at, text: `${total} · brouillon pas encore envoyé au client.`, cta: 'Reprendre' });
      }
      if (q.status === 'accepted') {
        const proj = T.projects.find((x) => x.id === q.project_id);
        if (!live.length) {
          todo.push({ ...base, at: q.accepted_at, text: `${total} · accepté le ${day(q.accepted_at)} : ${Number(q.totals && q.totals.deposit) > 0 ? 'faites la facture d\'acompte' : 'faites la facture'}.`, cta: 'Facturer' });
        } else if (live.some((i) => i.kind === 'acompte') && proj && proj.delivered_at) {
          todo.push({ ...base, at: proj.delivered_at, text: `Projet livré le ${day(proj.delivered_at)} : faites la facture de solde.`, cta: 'Facturer' });
        }
      }
      live.filter((i) => !i.paid_at && i.due && i.due < today).forEach((i) => todo.push({
        ...base, tag: 'Facture', hot: true, at: i.due, title: `${i.number} · ${q.title || 'Sans titre'}`,
        text: `${eur(i.total)} à recevoir depuis le ${dvDate(i.due)}.`, cta: 'Voir',
      }));
    });
    todo.sort((a, b) => Number(!!b.hot) - Number(!!a.hot) || Number(!!a.soft) - Number(!!b.soft) || String(a.at).localeCompare(String(b.at)));
    wait.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return { todo, wait };
  }

  function taskRow(t) {
    return hx('li', { class: `tdr${t.hot ? ' is-hot' : ''}${t.soft ? ' is-soft' : ''}` },
      hx('span', { class: 'tdr__tag', text: t.tag }),
      hx('a', { class: 'tdr__main', href: t.href },
        hx('span', { class: 'tdr__title', text: t.title }),
        t.sub ? hx('span', { class: 'tdr__sub', text: t.sub }) : null,
        hx('span', { class: 'tdr__text', text: t.text })),
      t.cta ? hx('a', { class: `btn ${t.hot ? 'btn--rec' : 'btn--ghost'} tdr__cta`, href: t.href, text: t.cta }) : hx('span', { class: 'tdr__go', 'aria-hidden': 'true', text: '→' }));
  }

  // Nouveau projet (fenêtre), depuis « À faire » ou « Projets »
  function bindNewProject(sb) {
    const dlg = $('[data-newp-dlg]');
    const form = $('[data-new-project]');
    const err = $('[data-newp-err]');
    const newCode = () => {
      const a = new Uint32Array(1);
      crypto.getRandomValues(a);
      return String(a[0] % 1000000).padStart(6, '0');
    };
    $$('[data-newp-open]').forEach((b) => {
      b.hidden = false;
      b.onclick = () => {
        form.reset();
        $('[data-new-code]').value = newCode();
        err.textContent = '';
        dlg.showModal();
        form.elements.title.focus();
      };
    });
    if (form.dataset.bound) return;
    form.dataset.bound = '1';
    const ok = $('[data-newp-ok]');
    // Entrée dans un champ : créer (et pas « Annuler », premier bouton du formulaire)
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.isComposing) { e.preventDefault(); ok.click(); }
    });
    ok.addEventListener('click', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const title = String(fd.get('title') || '').trim();
      const client = String(fd.get('client') || '').trim();
      const code = String(fd.get('code') || '').trim();
      const members = String(fd.get('members') || '').split(/\n+/).map((line) => {
        const [mail, ...rest] = line.split(/[,;]/);
        return { email: (mail || '').trim().toLowerCase(), name: rest.join(' ').trim() };
      }).filter((m) => m.email);
      const bad = members.find((m) => !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(m.email));
      if (!title || !client) { err.textContent = 'Il faut un titre et un client.'; return; }
      if (!members.length || bad) { err.textContent = bad ? `Email invalide : ${bad.email}` : 'Ajoutez au moins un email du client.'; return; }
      if (code.length < 6) { err.textContent = 'Le code du projet fait au moins 6 caractères.'; return; }
      ok.disabled = true;
      const { data, error } = await sb.rpc('create_project', {
        p_title: title, p_client: client, p_rounds: Number(fd.get('rounds')), p_code: code, p_members: members,
      });
      ok.disabled = false;
      if (error) { err.textContent = fr(error); return; }
      location.href = `?p=${data}`;
    });
  }

  /* ---------- « À faire » : l'accueil de l'équipe ---------- */
  async function startToday(sb, me) {
    show('today');
    document.title = 'À faire · Espace équipe BORDZZ';
    const body = $('[data-td]');
    $('[data-td-kicker]').textContent = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    $('[data-td-title]').textContent = `${new Date().getHours() < 18 ? 'Bonjour' : 'Bonsoir'} ${me.name}`;
    bindNewProject(sb);
    let T;
    try { T = await teamLoad(sb, me); } catch (e) { put(body, hx('p', { class: 'st__state', text: fr(e) })); return; }
    navCounts(T);
    const { todo, wait } = teamTasks(T);
    const sum = (a, f) => a.reduce((x, y) => x + Number(f(y) || 0), 0);
    const unpaid = T.invoices.filter((i) => i.kind !== 'avoir' && !i.cancelled_at && !i.paid_at);
    const pendingQ = T.quotes.filter((q) => ['sent', 'viewed'].includes(q.status));
    const running = T.projects.filter((p) => !p.delivered_at);
    const plan = calAhead(T, 7);
    const tile = (l, v, s, href) => hx('a', { class: 'st__kpi td__kpi', href },
      hx('span', { class: 'st__kpi-l', text: l }), hx('span', { class: 'st__kpi-v', text: v }), hx('span', { class: 'st__kpi-s', text: s }));
    put(body,
      hx('h2', { class: 'td__h' }, 'À faire ', hx('b', { text: String(todo.length) })),
      todo.length
        ? hx('ol', { class: 'tdl' }, todo.map(taskRow))
        : hx('p', { class: 'td__empty', text: 'Rien à faire pour l\'instant : tout est à jour.' }),
      plan.length ? [
        hx('h2', { class: 'td__h' }, 'Au planning ', hx('b', { text: String(plan.length) }), hx('a', { class: 'td__more', href: '?calendrier' }, 'Calendrier →')),
        hx('ol', { class: 'tdp' }, plan.slice(0, 8).map((x) => hx('li', {}, hx('a', { class: 'tdp__r', href: x.href, 'data-k': x.kind },
          hx('span', { class: 'tdp__d', text: x.s === dvToday() ? `Aujourd'hui${x.t ? ` · ${calH(x.t)}` : ''}` : x.s === dvAddDays(dvToday(), 1) ? `Demain${x.t ? ` · ${calH(x.t)}` : ''}` : x.when }),
          hx('span', { class: 'tdp__t', text: x.title }),
          hx('span', { class: 'tdp__m', text: [x.kind === 'quote' ? 'Devis accepté' : CAL_KINDS[x.kind], x.place, x.people.join(', ')].filter(Boolean).join(' · ') }))))),
        plan.length > 8 ? hx('p', { class: 'td__lead tdp__more' }, hx('a', { href: '?calendrier&v=agenda' }, `Et ${plural(plan.length - 8, 'autre date', 'autres dates')} cette semaine →`)) : null,
      ] : null,
      wait.length ? [
        hx('h2', { class: 'td__h' }, 'Chez les clients ', hx('b', { text: String(wait.length) })),
        hx('p', { class: 'td__lead', text: 'Rien à faire de votre côté : ils regardent, commentent ou décident. Ça passe dans « À faire » dès qu\'ils répondent (ou au bout de 7 jours sans réponse pour un devis).' }),
        hx('ol', { class: 'tdl tdl--wait' }, wait.map(taskRow)),
      ] : null,
      hx('div', { class: 'st__kpis td__kpis' },
        tile('Projets en cours', String(running.length), plural(T.projects.length - running.length, 'projet livré', 'projets livrés'), '?projets'),
        tile('Devis en attente', eur0(sum(pendingQ, (q) => q.totals && q.totals.total)), plural(pendingQ.length, 'devis envoyé', 'devis envoyés'), '?devis'),
        tile('À encaisser', eur0(sum(unpaid, (i) => i.total)), plural(unpaid.length, 'facture', 'factures'), '?devis')));
  }

  /* ---------- Projets (équipe) : rangés par « à qui de jouer » ---------- */
  async function startTeamProjects(sb, me) {
    show('projects');
    document.title = 'Projets · Espace équipe BORDZZ';
    $('[data-hub-kicker]').textContent = 'Espace équipe';
    $('[data-me-email]').hidden = true;
    $('.me__out').hidden = true;
    $('[data-projects]').hidden = true;
    const box = $('[data-projects-team]');
    box.hidden = false;
    bindNewProject(sb);
    let T;
    try { T = await teamLoad(sb, me); } catch (e) { put(box, hx('p', { class: 'st__state', text: fr(e) })); return; }
    navCounts(T);
    const card = (p) => {
      const s = projState(p, T);
      const q = T.quotes.find((x) => x.project_id === p.id);
      const meta = [s.last ? `V${s.last}` : 'aucune version', `${s.used} tour${s.used > 1 ? 's' : ''} sur ${p.rounds_allowed}`, q ? `devis ${q.number}` : '', `ouvert le ${day(p.created_at)}`];
      return hx('li', {}, hx('a', { class: 'pcard', href: `?p=${p.id}` },
        hx('span', {}, hx('span', { class: 'pcard__client', text: p.client_name }), hx('span', { class: 'pcard__title', text: p.title }),
          hx('span', { class: 'pcard__meta', text: meta.filter(Boolean).join(' · ') })),
        hx('span', { class: 'pcard__status', 'data-tone': s.tone, text: s.label }),
        hx('span', { class: 'pcard__go', 'aria-hidden': 'true', text: '→' })));
    };
    const of = (stages) => T.projects.filter((p) => stages.includes(projState(p, T).stage));
    const mine = of(['first', 'feedback', 'deliver']);
    const theirs = of(['client']);
    const done = of(['done']);
    const head = (title, n) => hx('h2', { class: 'td__h' }, `${title} `, hx('b', { text: String(n) }));
    put(box,
      !T.projects.length ? hx('p', { class: 'td__empty', text: 'Pas encore de projet. Un devis accepté en crée un tout seul ; sinon, « Nouveau projet ».' }) : [
        hx('section', { class: 'tp__group' }, head('À vous de jouer', mine.length),
          hx('p', { class: 'td__lead', text: 'Mettre en ligne un montage, traiter des retours, livrer.' }),
          mine.length ? hx('ol', { class: 'projects' }, mine.map(card)) : hx('p', { class: 'td__empty', text: 'Rien à faire sur les projets.' })),
        hx('section', { class: 'tp__group' }, head('Chez le client', theirs.length),
          hx('p', { class: 'td__lead', text: 'Le client regarde la dernière version : il commente ou il valide.' }),
          theirs.length ? hx('ol', { class: 'projects' }, theirs.map(card)) : hx('p', { class: 'td__empty', text: 'Aucun projet chez un client en ce moment.' })),
        done.length ? hx('details', { class: 'tp__group tp__done' },
          hx('summary', {}, hx('span', { class: 'td__h' }, 'Livrés ', hx('b', { text: String(done.length) }))),
          hx('ol', { class: 'projects' }, done.map(card))) : null,
      ]);
  }

  /* ---------- Tâches : un tableau façon Trello (idées, à faire, en cours, fait) ---------- */
  const TK_COLS = [['idea', 'Idées'], ['todo', 'À faire'], ['doing', 'En cours'], ['done', 'Fait']];
  const TK_LABELS = { tournage: 'Tournage', montage: 'Montage', admin: 'Admin', com: 'Com', materiel: 'Matériel' };
  const tkShort = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  function tkDue(t) {
    if (!t.due) return null;
    const today = dvToday();
    if (t.status === 'done') return { text: tkShort(t.due), tone: '' };
    if (t.due < today) return { text: `En retard · ${tkShort(t.due)}`, tone: 'late' };
    if (t.due === today) return { text: 'Aujourd\'hui', tone: 'soon' };
    if (t.due === dvAddDays(today, 1)) return { text: 'Demain', tone: 'soon' };
    return { text: tkShort(t.due), tone: '' };
  }

  async function startTasks(sb, me) {
    show('taches');
    document.title = 'Tâches · Espace équipe BORDZZ';
    const body = $('[data-tk]');
    const dlg = $('[data-tk-dlg]');
    const form = $('[data-tk-form]');
    let tasks = [];
    let team = [];
    let projects = [];
    let quotes = [];
    let filter = localStorage.getItem('bz-tk-filter') || 'all';
    let showOldDone = false;
    let addCol = null;
    let dragId = null;
    let board = null;

    async function load() {
      const [a, b, c, d] = await Promise.all([
        sb.from('team_tasks').select('*').order('position'),
        sb.from('team').select('name').order('name'),
        sb.from('projects').select('id,title,client_name,delivered_at').order('created_at', { ascending: false }),
        sb.from('quotes').select('id,number,title,status').order('created_at', { ascending: false }).limit(200),
      ]);
      if (a.error) throw a.error;
      tasks = a.data || [];
      team = [...new Set((b.data || []).map((r) => r.name).filter(Boolean))];
      projects = c.data || [];
      quotes = d.data || [];
    }
    try { await load(); } catch (e) {
      const missing = /team_tasks|42P01|PGRST205/.test(`${e.code} ${e.message}`);
      put(body, hx('p', { class: 'dve__lock is-warn', text: missing ? 'Le tableau des tâches arrive avec la mise à jour de la base : relancez supabase/schema.sql dans Supabase (SQL Editor), puis rechargez la page.' : fr(e) }));
      return;
    }
    if (filter !== 'all' && filter !== 'me' && !team.includes(filter)) filter = 'all';

    const colTasks = (st) => tasks.filter((t) => t.status === st).sort((a, b) => a.position - b.position);
    const who = () => (filter === 'all' ? null : filter === 'me' ? me.name : filter);
    const visible = (t) => filter === 'all' || t.assignee === who();
    const endOf = (st) => { const c = colTasks(st); return c.length ? c[c.length - 1].position + 1 : 0; };
    const topOf = (st) => { const c = colTasks(st); return c.length ? c[0].position - 1 : 0; };

    // Enregistre un changement tout de suite à l'écran, puis dans la base (et revient en arrière si ça échoue)
    async function patch(t, ch) {
      const before = { ...t };
      const at = new Date().toISOString();
      Object.assign(t, ch, { updated_at: at });
      render();
      const { error } = await sb.from('team_tasks').update({ ...ch, updated_at: at }).eq('id', t.id);
      if (error) { Object.assign(t, before); render(); toast(fr(error)); return false; }
      tkBadge(tasks, me.name);
      return true;
    }
    const move = (t, st, position) => patch(t, {
      status: st, position, done_at: st === 'done' ? (t.status === 'done' ? t.done_at : new Date().toISOString()) : null,
    });
    const toggleDone = (t) => (t.status === 'done' ? move(t, 'todo', endOf('todo')) : move(t, 'done', topOf('done')));

    async function create(st, ta) {
      const title = ta.value.trim().replace(/\s+/g, ' ').slice(0, 200);
      if (!title) { ta.focus(); return; }
      const now = new Date().toISOString();
      const t = {
        id: crypto.randomUUID(), title, notes: '', status: st, position: endOf(st), assignee: who(), due: null, label: '',
        project_id: null, quote_id: null, created_by: me.name || '', created_at: now, updated_at: now, done_at: null,
      };
      tasks.push(t);
      render();
      const { error } = await sb.from('team_tasks').insert(t);
      if (error) { tasks = tasks.filter((x) => x !== t); render(); toast(fr(error)); return; }
      tkBadge(tasks, me.name);
    }

    /* Glisser-déposer (souris) ; au doigt, la fenêtre de la carte a le choix de la colonne */
    const ph = hx('li', { class: 'tkc__ph', 'aria-hidden': 'true' });
    const sib = (el, dir) => { let x = el[dir]; while (x && (!x.classList.contains('tkc') || x.classList.contains('is-drag'))) x = x[dir]; return x; };
    function onOver(e, list) {
      if (!dragId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const before = [...list.querySelectorAll('.tkc:not(.is-drag)')].find((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
      if (before) { if (ph.nextElementSibling !== before) list.insertBefore(ph, before); } else if (list.lastElementChild !== ph) list.append(ph);
    }
    function onDrop(e, st) {
      if (!dragId) return;
      e.preventDefault();
      const t = tasks.find((x) => x.id === dragId);
      const posOf = (el) => tasks.find((x) => x.id === el.dataset.id).position;
      const a = ph.parentNode ? sib(ph, 'previousElementSibling') : null;
      const b = ph.parentNode ? sib(ph, 'nextElementSibling') : null;
      let p;
      if (a && b) p = (posOf(a) + posOf(b)) / 2;
      else if (a) p = posOf(a) + 1;
      else if (b) p = posOf(b) - 1;
      else p = endOf(st);
      ph.remove();
      dragId = null;
      if (t && (t.status !== st || t.position !== p)) move(t, st, p);
    }

    function card(t) {
      const due = tkDue(t);
      const proj = t.project_id && projects.find((x) => x.id === t.project_id);
      const quo = t.quote_id && quotes.find((x) => x.id === t.quote_id);
      const li = hx('li', {
        class: `tkc${t.status === 'done' ? ' is-done' : ''}`, id: `t${t.id}`, 'data-id': t.id, 'data-label': t.label || null, draggable: 'true',
        ondragstart: (e) => {
          dragId = t.id;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', t.id);
          requestAnimationFrame(() => li.classList.add('is-drag'));
        },
        ondragend: () => { dragId = null; ph.remove(); li.classList.remove('is-drag'); },
      },
      hx('button', {
        class: 'tkc__check', type: 'button', 'aria-pressed': String(t.status === 'done'),
        'aria-label': t.status === 'done' ? `Remettre « ${t.title} » à faire` : `Marquer « ${t.title} » comme faite`, onclick: () => toggleDone(t),
      }),
      hx('button', { class: 'tkc__open', type: 'button', onclick: () => openCard(t) },
        t.label ? hx('span', { class: 'tkc__label', text: TK_LABELS[t.label] }) : null,
        hx('span', { class: 'tkc__title', text: t.title }),
        hx('span', { class: 'tkc__meta' },
          due ? hx('span', { class: `tkc__due${due.tone ? ` is-${due.tone}` : ''}`, text: due.text }) : null,
          t.notes ? hx('span', { class: 'tkc__notes', title: 'Il y a des notes', text: '≡ notes' }) : null,
          proj ? hx('span', { class: 'tkc__link', text: `▸ ${proj.title}` }) : null,
          quo ? hx('span', { class: 'tkc__link', text: `▸ ${quo.number}` }) : null,
          t.assignee ? hx('span', { class: 'tkc__who', title: `Pour ${t.assignee}`, text: t.assignee }) : null)));
      return li;
    }

    function adder(st) {
      if (addCol !== st) {
        return hx('button', { class: 'tkcol__add', type: 'button', onclick: () => { addCol = st; render(); } }, '+ Ajouter une carte');
      }
      const ta = hx('textarea', {
        class: 'tkcol__input', rows: '2', maxlength: '200', placeholder: 'Titre de la carte… (Entrée pour ajouter)', 'aria-label': 'Titre de la nouvelle carte', 'data-tk-new': st,
        onkeydown: (e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); create(st, ta); }
          if (e.key === 'Escape') { addCol = null; render(); }
        },
      });
      return hx('div', { class: 'tkcol__new' }, ta, hx('div', { class: 'tkcol__new-acts' },
        hx('button', { class: 'btn btn--rec', type: 'button', onclick: () => create(st, ta) }, 'Ajouter'),
        hx('button', { class: 'link', type: 'button', onclick: () => { addCol = null; render(); } }, 'Fermer')));
    }

    function column([st, name]) {
      let list = colTasks(st);
      let old = 0;
      if (st === 'done' && !showOldDone) {
        const cut = Date.now() - 14 * 864e5;
        const keep = list.filter((t) => !t.done_at || new Date(t.done_at) > cut);
        old = list.length - keep.length;
        list = keep;
      }
      const shown = list.filter(visible);
      const ol = hx('ol', { class: 'tkl' }, shown.map(card));
      return hx('section', {
        class: 'tkcol', 'data-col': st, 'aria-label': name,
        ondragover: (e) => onOver(e, ol), ondrop: (e) => onDrop(e, st),
      },
      hx('h2', { class: 'tkcol__h' }, name, ' ', hx('b', { text: String(shown.length) })),
      ol,
      old ? hx('button', { class: 'link tkcol__more', type: 'button', onclick: () => { showOldDone = true; render(); } }, `Voir ${plural(old, 'carte faite il y a plus de 2 semaines', 'cartes faites il y a plus de 2 semaines')}`) : null,
      st === 'done' ? null : adder(st));
    }

    function renderFilters() {
      const open = (n) => tasks.filter((t) => t.status !== 'done' && (n === 'all' || t.assignee === (n === 'me' ? me.name : n))).length;
      const chip = (k, l) => hx('button', {
        class: 'chip', type: 'button', 'aria-pressed': String(filter === k),
        onclick: () => { filter = k; localStorage.setItem('bz-tk-filter', k); render(); },
      }, `${l} · ${open(k)}`);
      put($('[data-tk-filters]'), chip('all', 'Tout le monde'), chip('me', 'Mes cartes'), team.filter((n) => n !== me.name).map((n) => chip(n, n)));
    }

    function render() {
      const sl = board ? board.scrollLeft : 0;
      renderFilters();
      board = hx('div', { class: 'tkb' }, TK_COLS.map(column));
      put(body, board,
        hx('p', { class: 'pf__note', text: 'Glissez une carte d\'une colonne à l\'autre (ou ouvrez-la pour choisir sa colonne). Le rond coche la carte comme faite. Les cartes qui arrivent à échéance passent dans « À faire » pour la personne concernée.' }));
      board.scrollLeft = sl;
      if (addCol) { const ta = $(`[data-tk-new="${addCol}"]`); if (ta) ta.focus(); }
    }

    /* La fenêtre d'une carte */
    function openCard(t) {
      const opt = (v, l, cur) => hx('option', { value: v, selected: v === (cur ?? '') }, l);
      const field = (label, input, cls = '') => hx('label', { class: `field field--paper ${cls}` }, hx('span', { text: label }), input);
      const projOpts = projects.filter((p) => !p.delivered_at || p.id === t.project_id);
      const quoteOpts = quotes.filter((q) => q.status !== 'cancelled' || q.id === t.quote_id);
      const title = hx('input', { type: 'text', name: 'title', maxlength: '200', required: true, value: t.title });
      const err = hx('small', { class: 'confirm__err', role: 'alert' });
      const proj = t.project_id && projects.find((x) => x.id === t.project_id);
      const quo = t.quote_id && quotes.find((x) => x.id === t.quote_id);
      const dueIn = hx('input', { type: 'date', name: 'due', value: t.due || '' });
      const setDue = (d) => { dueIn.value = d; };
      put(form,
        hx('h2', { id: 'tkd-title', class: 'sr-only', text: 'Carte' }),
        field('Titre', title, 'field--wide'),
        field('Notes', hx('textarea', { name: 'notes', rows: '5', maxlength: '4000', placeholder: 'Détails, liens, liste de choses à ne pas oublier…', value: t.notes || '' }), 'field--wide'),
        hx('div', { class: 'newp__grid' },
          field('Colonne', hx('select', { name: 'status' }, TK_COLS.map(([k, l]) => opt(k, l, t.status)))),
          field('Pour', hx('select', { name: 'assignee' }, opt('', 'Personne en particulier', t.assignee || ''), [...new Set([...team, ...(t.assignee ? [t.assignee] : [])])].map((n) => opt(n, n, t.assignee || '')))),
          hx('div', { class: 'field field--paper' }, hx('span', { text: 'Échéance' }), dueIn,
            hx('span', { class: 'tkd__quick' },
              hx('button', { class: 'link', type: 'button', onclick: () => setDue(dvToday()) }, 'aujourd\'hui'),
              hx('button', { class: 'link', type: 'button', onclick: () => setDue(dvAddDays(dvToday(), 1)) }, 'demain'),
              hx('button', { class: 'link', type: 'button', onclick: () => setDue(dvAddDays(dvToday(), 7)) }, 'dans 7 j'),
              hx('button', { class: 'link', type: 'button', onclick: () => setDue('') }, 'aucune'))),
          field('Étiquette', hx('select', { name: 'label' }, opt('', 'Aucune', t.label || ''), Object.entries(TK_LABELS).map(([k, l]) => opt(k, l, t.label || '')))),
          field('Projet', hx('select', { name: 'project_id' }, opt('', 'Aucun', t.project_id || ''), projOpts.map((p) => opt(p.id, `${p.title} · ${p.client_name}`, t.project_id || '')))),
          field('Devis', hx('select', { name: 'quote_id' }, opt('', 'Aucun', t.quote_id || ''), quoteOpts.map((q) => opt(q.id, `${q.number} · ${q.title || 'Sans titre'}`, t.quote_id || ''))))),
        proj || quo ? hx('p', { class: 'dlg__p tkd__links' },
          proj ? hx('a', { href: `?p=${proj.id}` }, 'Ouvrir le projet →') : null,
          quo ? hx('a', { href: `?devis=${quo.id}` }, `Ouvrir le devis ${quo.number} →`) : null) : null,
        hx('p', { class: 'dlg__p tkd__by', text: `Créée${t.created_by ? ` par ${t.created_by}` : ''} le ${dvWhen(t.created_at)}${t.done_at ? ` · faite le ${dvWhen(t.done_at)}` : ''}.` }),
        err,
        hx('div', { class: 'confirm__actions tkd__acts' },
          hx('button', { class: 'btn btn--danger', type: 'button', onclick: () => remove(t) }, 'Supprimer'),
          hx('button', { class: 'btn btn--ghost', value: 'cancel', formnovalidate: true }, 'Annuler'),
          hx('button', { class: 'btn btn--rec', type: 'button', onclick: () => save(t, err) }, 'Enregistrer')));
      title.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(t, err); } });
      dlg.showModal();
      title.focus();
    }
    async function save(t, err) {
      const fd = new FormData(form);
      const title = String(fd.get('title') || '').trim().replace(/\s+/g, ' ');
      if (!title) { err.textContent = 'Il faut un titre.'; return; }
      const st = String(fd.get('status'));
      const ch = {
        title: title.slice(0, 200),
        notes: String(fd.get('notes') || '').trim().slice(0, 4000),
        assignee: String(fd.get('assignee') || '') || null,
        due: String(fd.get('due') || '') || null,
        label: String(fd.get('label') || ''),
        project_id: String(fd.get('project_id') || '') || null,
        quote_id: String(fd.get('quote_id') || '') || null,
      };
      if (st !== t.status) Object.assign(ch, { status: st, position: st === 'done' ? topOf(st) : endOf(st), done_at: st === 'done' ? new Date().toISOString() : null });
      dlg.close();
      await patch(t, ch);
    }
    async function remove(t) {
      if (!window.confirm(`Supprimer la carte « ${t.title} » ? C'est définitif.`)) return;
      dlg.close();
      const { error } = await sb.from('team_tasks').delete().eq('id', t.id);
      if (error) { toast(fr(error)); return; }
      tasks = tasks.filter((x) => x !== t);
      render();
      tkBadge(tasks, me.name);
    }
    dlg.addEventListener('close', () => {
      if (/^#t/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
    });

    render();
    tkBadge(tasks, me.name);
    // Petit écran (une colonne à la fois) : on arrive sur « À faire », pas sur « Idées »
    const todoCol = $('.tkcol[data-col="todo"]', board);
    if (board.scrollWidth > board.clientWidth + 4 && todoCol) board.scrollLeft = todoCol.offsetLeft - board.firstElementChild.offsetLeft;
    // Arrivée depuis « À faire » (?taches#t…) : la carte s'ouvre
    const target = /^#t(.+)$/.exec(location.hash);
    const tt = target && tasks.find((t) => t.id === target[1]);
    if (tt) openCard(tt);
    // Retour sur l'onglet : on recharge (les autres ont peut-être bougé des cartes)
    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState !== 'visible' || dlg.open || dragId || addCol) return;
      try { await load(); render(); } catch (e) { /* on garde l'affichage */ }
    });
  }

  /* ==========================================================================
     CALENDRIER : les événements de l'équipe (tournages, montage, rendez-vous,
     livraisons, indispos), et sans les recopier : les échéances des tâches,
     les dates des devis, les échéances des factures, les jours fériés.
     Vues mois, semaine, jour, agenda ; glisser pour déplacer ; export .ics.
     ========================================================================== */
  const CAL_KINDS = { tournage: 'Tournage', montage: 'Montage', rdv: 'Rendez-vous', livraison: 'Livraison', indispo: 'Indispo', autre: 'Autre' };
  const CAL_LAYERS = [['tournage', 'Tournages'], ['montage', 'Montage'], ['rdv', 'Rendez-vous'], ['livraison', 'Livraisons'], ['indispo', 'Indispos'], ['autre', 'Autres'],
    ['task', 'Échéances des tâches'], ['quote', 'Dates des devis'], ['invoice', 'Factures à encaisser'], ['holiday', 'Jours fériés']];
  const CAL_REPEAT = { '': 'Ne se répète pas', week: 'Chaque semaine', '2weeks': 'Toutes les 2 semaines', month: 'Chaque mois', year: 'Chaque année' };
  const CAL_VIEWS = [['mois', 'Mois'], ['semaine', 'Semaine'], ['jour', 'Jour'], ['agenda', 'Agenda']];
  const CAL_DOW = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
  const CAL_QUOTE_ON = ['sent', 'viewed', 'accepted', 'invoiced', 'paid'];
  const CAL_BUSY = ['tournage', 'montage', 'rdv'];
  const CAL_PX = 0.8; // hauteur d'une minute dans les vues semaine et jour (48 px l'heure)
  const calD = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d, 12); };
  const calIso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const calDiff = (a, b) => Math.round((calD(b) - calD(a)) / 864e5);
  const calDow = (s) => (calD(s).getDay() + 6) % 7;
  const calMonday = (s) => dvAddDays(s, -calDow(s));
  const calMin = (t) => { if (!t) return null; const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
  const calHM = (n) => { const x = Math.max(0, Math.min(1439, Math.round(n))); return `${pad(Math.floor(x / 60))}:${pad(x % 60)}`; };
  const calH = (t) => { const n = calMin(t); return n % 60 ? `${Math.floor(n / 60)}h${pad(n % 60)}` : `${n / 60}h`; };
  const calFmt = (s, o) => calD(s).toLocaleDateString('fr-FR', o || { weekday: 'long', day: 'numeric', month: 'long' });
  const calCap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const calMonthEnd = (s) => { const d = calD(s); return calIso(new Date(d.getFullYear(), d.getMonth() + 1, 0, 12)); };
  const calShiftMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); return calIso(new Date(y, m - 1 + n, 1, 12)).slice(0, 7); };
  const calSnap = (m) => Math.round(m / 15) * 15;
  const calAllDay = (it) => !it.t1 || it.s !== it.e;
  function calWeekNo(s) {
    const d = calD(s);
    d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
    const w1 = new Date(d.getFullYear(), 0, 4, 12);
    return 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7);
  }
  // Jours fériés (France métropolitaine), Pâques par le calcul de Meeus
  const CAL_HOL = new Map();
  function calHoliday(s) {
    const y = Number(s.slice(0, 4));
    if (!CAL_HOL.has(y)) {
      const a = y % 19; const b = Math.floor(y / 100); const c = y % 100; const d = Math.floor(b / 4); const e = b % 4;
      const f = Math.floor((b + 8) / 25); const g = Math.floor((b - f + 1) / 3); const h = (19 * a + b - d - g + 15) % 30;
      const i = Math.floor(c / 4); const k = c % 4; const l = (32 + 2 * e + 2 * i - h - k) % 7; const m = Math.floor((a + 11 * h + 22 * l) / 451);
      const easter = `${y}-${pad(Math.floor((h + l - 7 * m + 114) / 31))}-${pad(((h + l - 7 * m + 114) % 31) + 1)}`;
      CAL_HOL.set(y, new Map([[`${y}-01-01`, 'Jour de l\'an'], [dvAddDays(easter, 1), 'Lundi de Pâques'], [`${y}-05-01`, 'Fête du Travail'], [`${y}-05-08`, '8 mai 1945'],
        [dvAddDays(easter, 39), 'Ascension'], [dvAddDays(easter, 50), 'Lundi de Pentecôte'], [`${y}-07-14`, 'Fête nationale'], [`${y}-08-15`, 'Assomption'],
        [`${y}-11-01`, 'Toussaint'], [`${y}-11-11`, 'Armistice'], [`${y}-12-25`, 'Noël']]));
    }
    return CAL_HOL.get(y).get(s) || '';
  }
  // Les jours où commence un événement (répété ou non) entre from et to
  function calOccur(ev, from, to) {
    const len = calDiff(ev.start_day, ev.end_day);
    if (!ev.repeat) return ev.end_day >= from && ev.start_day <= to ? [ev.start_day] : [];
    const out = [];
    const until = ev.repeat_until && ev.repeat_until < to ? ev.repeat_until : to;
    const skip = new Set(ev.skip_days || []);
    const d0 = calD(ev.start_day);
    const step = ev.repeat === 'week' ? 7 : ev.repeat === '2weeks' ? 14 : 0;
    let i = 0;
    // Saute directement près de la période affichée (séries anciennes)
    if (step) i = Math.max(0, Math.floor((calDiff(ev.start_day, from) - len) / step) - 1);
    for (let n = 0; n < 1500; n += 1, i += 1) {
      let s;
      if (step) s = dvAddDays(ev.start_day, i * step);
      else {
        const base = new Date(d0.getFullYear() + (ev.repeat === 'year' ? i : 0), d0.getMonth() + (ev.repeat === 'month' ? i : 0), 1, 12);
        if (d0.getDate() > new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate()) continue; // pas de 31 en avril
        base.setDate(d0.getDate());
        s = calIso(base);
      }
      if (s > until) break;
      if (dvAddDays(s, len) < from || skip.has(s)) continue;
      out.push(s);
    }
    return out;
  }
  // « Lun. 14 déc. · 14h – 16h », « Du 3 au 5 janv. »
  function calWhen(ev, s = ev.start_day) {
    const len = calDiff(ev.start_day, ev.end_day);
    const e = dvAddDays(s, len);
    const sh = (x) => calFmt(x, { weekday: 'short', day: 'numeric', month: 'short' });
    if (!len) return ev.start_time ? `${calCap(sh(s))} · ${calH(ev.start_time)} – ${calH(ev.end_time)}` : `${calCap(sh(s))} · toute la journée`;
    return ev.start_time ? `Du ${sh(s)} ${calH(ev.start_time)} au ${sh(e)} ${calH(ev.end_time)}` : `Du ${sh(s)} au ${sh(e)}`;
  }
  // Les prochains jours (accueil « À faire ») : événements de l'équipe et dates des devis
  function calAhead(T, n) {
    const from = dvToday();
    const to = dvAddDays(from, n - 1);
    const out = [];
    (T.events || []).forEach((ev) => {
      if (ev.people && ev.people.length && T.me && !ev.people.includes(T.me) && ev.kind !== 'indispo') return;
      calOccur(ev, from, to).forEach((s) => out.push({ s: s < from ? from : s, t: ev.start_time && ev.start_day === ev.end_day ? ev.start_time.slice(0, 5) : '', kind: ev.kind, title: ev.title, when: calWhen(ev, s), place: ev.place, people: ev.people || [], href: `?calendrier&v=jour&d=${s < from ? from : s}#e${ev.id}` }));
    });
    (T.quotes || []).forEach((q) => {
      if (!q.event_date || !['accepted', 'invoiced', 'paid'].includes(q.status)) return;
      const e = q.event_end && q.event_end > q.event_date ? q.event_end : q.event_date;
      if (e < from || q.event_date > to) return;
      out.push({ s: q.event_date < from ? from : q.event_date, t: '', kind: 'quote', title: q.title || 'Sans titre', when: calWhen({ start_day: q.event_date, end_day: e }), place: q.event_place, people: [], href: `?devis=${q.id}` });
    });
    return out.sort((a, b) => a.s.localeCompare(b.s) || a.t.localeCompare(b.t));
  }
  // Un fichier .ics (Google Agenda, Apple Calendrier, Outlook) : heures « flottantes », celles de Paris pour l'équipe
  function calIcs(events, quotes) {
    const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
    const dt = (d) => d.replace(/-/g, '');
    const tm = (t) => `T${String(t).slice(0, 5).replace(':', '')}00`;
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const enc = new TextEncoder();
    const fold = (line) => {
      const parts = [];
      let cur = '';
      let n = 0;
      for (const ch of line) {
        const b = enc.encode(ch).length;
        if (n + b > (parts.length ? 74 : 75)) { parts.push(cur); cur = ''; n = 0; }
        cur += ch;
        n += b;
      }
      parts.push(cur);
      return parts.join('\r\n ');
    };
    const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BORDZZ//Espace equipe//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:BORDZZ · équipe'];
    events.forEach((ev) => {
      L.push('BEGIN:VEVENT', `UID:${ev.id}@bordzz.fr`, `DTSTAMP:${stamp}`);
      if (ev.start_time) L.push(`DTSTART:${dt(ev.start_day)}${tm(ev.start_time)}`, `DTEND:${dt(ev.end_day)}${tm(ev.end_time)}`);
      else L.push(`DTSTART;VALUE=DATE:${dt(ev.start_day)}`, `DTEND;VALUE=DATE:${dt(dvAddDays(ev.end_day, 1))}`);
      if (ev.repeat) {
        const f = { week: 'WEEKLY', '2weeks': 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' }[ev.repeat];
        L.push(`RRULE:FREQ=${f}${ev.repeat === '2weeks' ? ';INTERVAL=2' : ''}${ev.repeat_until ? `;UNTIL=${dt(ev.repeat_until)}${ev.start_time ? 'T235959' : ''}` : ''}`);
        (ev.skip_days || []).forEach((s) => L.push(ev.start_time ? `EXDATE:${dt(s)}${tm(ev.start_time)}` : `EXDATE;VALUE=DATE:${dt(s)}`));
      }
      L.push(`SUMMARY:${esc(`${ev.kind && ev.kind !== 'autre' ? `${CAL_KINDS[ev.kind]} · ` : ''}${ev.title}`)}`);
      if (ev.place) L.push(`LOCATION:${esc(ev.place)}`);
      const desc = [ev.people && ev.people.length ? `Avec : ${ev.people.join(', ')}` : '', ev.notes || ''].filter(Boolean).join('\n\n');
      if (desc) L.push(`DESCRIPTION:${esc(desc)}`);
      L.push('END:VEVENT');
    });
    (quotes || []).forEach((q) => {
      const e = q.event_end && q.event_end > q.event_date ? q.event_end : q.event_date;
      L.push('BEGIN:VEVENT', `UID:devis-${q.id}@bordzz.fr`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${dt(q.event_date)}`, `DTEND;VALUE=DATE:${dt(dvAddDays(e, 1))}`,
        `SUMMARY:${esc(`Devis ${q.number} · ${q.title || 'Sans titre'}`)}`);
      if (q.event_place) L.push(`LOCATION:${esc(q.event_place)}`);
      L.push('END:VEVENT');
    });
    L.push('END:VCALENDAR');
    return `${L.map(fold).join('\r\n')}\r\n`;
  }
  function calDownload(text, name) {
    const a = hx('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' })), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  async function startCalendar(sb, me) {
    show('calendrier');
    document.title = 'Calendrier · Espace équipe BORDZZ';
    const main = $('[data-cal]');
    const side = $('[data-cal-side]');
    const tbar = $('[data-cal-bar]');
    const dlg = $('[data-cal-dlg]');
    const form = $('[data-cal-form]');
    const narrow = () => matchMedia('(max-width: 700px)').matches;
    const small = () => matchMedia('(max-width: 640px)').matches;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('bz-cal') || '{}') || {}; } catch (e) { saved = {}; }
    const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(calD(s).getTime());
    let view = CAL_VIEWS.some(([k]) => k === params.get('v')) ? params.get('v') : (CAL_VIEWS.some(([k]) => k === saved.view) ? saved.view : (narrow() ? 'agenda' : 'mois'));
    let cur = isDay(params.get('d')) ? params.get('d') : dvToday();
    let mini = cur.slice(0, 7);
    let who = typeof saved.who === 'string' ? saved.who : 'all';
    const off = new Set(Array.isArray(saved.off) ? saved.off : []);
    let query = '';
    let agendaDays = 60;
    let events = [];
    let tasks = [];
    let quotes = [];
    let invoices = [];
    let team = [];
    let projects = [];
    let lastScroll = null;
    const persist = () => localStorage.setItem('bz-cal', JSON.stringify({ view, who, off: [...off] }));

    async function load() {
      const [a, b, c, d, e, f] = await Promise.all([
        sb.from('team_events').select('*').order('start_day'),
        sb.from('team_tasks').select('id,title,notes,status,assignee,due,label,project_id').not('due', 'is', null),
        sb.from('quotes').select('id,number,status,title,client,event_date,event_end,event_place,event_note,project_id').order('created_at', { ascending: false }).limit(400),
        sb.from('invoices').select('id,number,quote_id,kind,total,due,paid_at,cancelled_at').is('paid_at', null).is('cancelled_at', null),
        sb.from('team').select('name').order('name'),
        sb.from('projects').select('id,title,client_name,delivered_at').order('created_at', { ascending: false }),
      ]);
      if (a.error) throw a.error;
      events = (a.data || []).map((ev) => ({ ...ev, people: ev.people || [], skip_days: ev.skip_days || [] }));
      tasks = b.data || [];
      quotes = c.data || [];
      invoices = d.data || [];
      team = [...new Set((e.data || []).map((r) => r.name).filter(Boolean))];
      projects = f.data || [];
    }
    try { await load(); } catch (e) {
      const missing = /team_events|42P01|PGRST205/.test(`${e.code} ${e.message}`);
      put(main, hx('p', { class: 'dve__lock is-warn', text: missing ? 'Le calendrier arrive avec la mise à jour de la base : relancez supabase/schema.sql dans Supabase (SQL Editor), puis rechargez la page.' : fr(e) }));
      return;
    }
    if (who !== 'all' && !team.includes(who)) who = 'all';
    const quoteById = (id) => quotes.find((q) => q.id === id);
    const clientOf = (q) => (q && q.client && (q.client.org || q.client.name)) || '';

    /* ---------- Ce qu'on affiche : un même format pour toutes les sources ---------- */
    const layerOf = (it) => (it.src === 'event' ? it.kind : it.src);
    const timeOverlap = (x, y) => calAllDay(x) || calAllDay(y) || (calMin(x.t1) < calMin(y.t2) && calMin(y.t1) < calMin(x.t2));
    // Quelqu'un d'indisponible, ou déjà pris ailleurs au même moment
    function clashes(x, pool) {
      if (x.src !== 'event' || !x.people.length || x.kind === 'autre') return [];
      const out = [];
      pool.forEach((y) => {
        if (y === x || y.src !== 'event' || !y.people.length || (y.ev && x.ev && y.ev.id === x.ev.id) || y.s > x.e || x.s > y.e) return;
        const both = y.people.filter((p) => x.people.includes(p));
        if (!both.length) return;
        if (y.kind === 'indispo' && x.kind !== 'indispo') out.push({ y, both, off: true });
        // Tournage, montage, rendez-vous occupent les gens ; une livraison est une échéance, pas un créneau
        else if (CAL_BUSY.includes(x.kind) && CAL_BUSY.includes(y.kind) && timeOverlap(x, y)) out.push({ y, both, off: false });
      });
      return out;
    }
    const clashText = (cs) => {
      const off = [...new Set(cs.filter((c) => c.off).flatMap((c) => c.both))];
      const busy = [...new Set(cs.filter((c) => !c.off).flatMap((c) => c.both))];
      return [off.length ? `${off.join(', ')} ${off.length > 1 ? 'sont indisponibles' : 'est indisponible'}` : '', busy.length ? `${busy.join(', ')} ${busy.length > 1 ? 'sont' : 'est'} déjà sur un autre événement` : ''].filter(Boolean).join(' · ');
    };
    function build(from, to) {
      const out = [];
      const t0 = dvToday();
      events.forEach((ev) => {
        const len = calDiff(ev.start_day, ev.end_day);
        calOccur(ev, from, to).forEach((s) => out.push({
          key: `e:${ev.id}:${s}`, src: 'event', kind: ev.kind, ev, occ: s, s, e: dvAddDays(s, len),
          t1: ev.start_time ? ev.start_time.slice(0, 5) : null, t2: ev.end_time ? ev.end_time.slice(0, 5) : null,
          title: ev.title, place: ev.place, notes: ev.notes, people: ev.people, drag: true,
        }));
      });
      tasks.forEach((t) => {
        if (t.due < from || t.due > to) return;
        out.push({ key: `t:${t.id}`, src: 'task', kind: 'task', task: t, s: t.due, e: t.due, t1: null, title: t.title, notes: t.notes, people: t.assignee ? [t.assignee] : [], done: t.status === 'done', late: t.status !== 'done' && t.due < t0, drag: true });
      });
      quotes.forEach((q) => {
        if (!q.event_date || !CAL_QUOTE_ON.includes(q.status)) return;
        const e = q.event_end && q.event_end > q.event_date ? q.event_end : q.event_date;
        if (e < from || q.event_date > to) return;
        out.push({ key: `q:${q.id}`, src: 'quote', kind: 'quote', quote: q, s: q.event_date, e, t1: null, title: `${q.title || 'Sans titre'}${clientOf(q) ? ` · ${clientOf(q)}` : ''}`, place: q.event_place, notes: q.event_note, sub: q.number, people: [], tentative: ['sent', 'viewed'].includes(q.status) });
      });
      invoices.forEach((i) => {
        if (i.kind === 'avoir' || !i.due || i.due < from || i.due > to) return;
        const q = quoteById(i.quote_id);
        out.push({ key: `i:${i.id}`, src: 'invoice', kind: 'invoice', inv: i, s: i.due, e: i.due, t1: null, title: `${i.number} · ${eur0(i.total)}`, sub: q ? `${q.title || ''} ${clientOf(q)}` : '', people: [], late: i.due < t0 });
      });
      out.forEach((x) => { x.warn = clashText(clashes(x, out)); });
      return out;
    }
    const pass = (it) => {
      if (off.has(layerOf(it))) return false;
      if (who !== 'all' && it.people.length && !it.people.includes(who)) return false;
      if (query && !`${it.title} ${it.place || ''} ${it.notes || ''} ${it.people.join(' ')} ${it.sub || ''} ${CAL_KINDS[it.kind] || ''}`.toLowerCase().includes(query)) return false;
      return true;
    };
    const itemsIn = (from, to) => build(from, to).filter(pass);
    const hol = (s) => (off.has('holiday') ? '' : calHoliday(s));
    const cmp = (a, b) => a.s.localeCompare(b.s) || (calDiff(b.s, b.e) - calDiff(a.s, a.e)) || (Number(!calAllDay(a)) - Number(!calAllDay(b)))
      || String(a.t1 || '').localeCompare(String(b.t1 || '')) || a.title.localeCompare(b.title);
    const tip = (it) => [it.title, it.src === 'event' ? calWhen(it.ev, it.occ) : '', it.place, it.people.length ? `Avec ${it.people.join(', ')}` : '', it.warn ? `⚠ ${it.warn}` : ''].filter(Boolean).join('\n');
    const pre = (it) => (it.src === 'task' ? (it.done ? '✓ ' : '○ ') : it.src === 'invoice' ? '€ ' : it.tentative ? '? ' : '');

    /* ---------- Glisser pour déplacer (souris) ---------- */
    let drag = null;
    let swallowUntil = 0;
    const swallow = () => Date.now() < swallowUntil;
    const ghost = hx('div', { class: 'cale cale--ghost', 'aria-hidden': 'true' });
    function dayAt(x, y) {
      const el = document.elementFromPoint(x, y);
      const c = el && el.closest('[data-day]');
      if (!c || !main.contains(c)) return null;
      const r = { day: c.dataset.day, el: c };
      if (c.dataset.timed) r.min = Math.max(0, Math.min(1439, (y - c.getBoundingClientRect().top) / CAL_PX));
      return r;
    }
    function begin(e, it, mode, el) {
      if (e.button !== 0 || e.pointerType !== 'mouse' || (it && !it.drag)) return;
      const prev = el ? el.style.pointerEvents : '';
      if (el) el.style.pointerEvents = 'none';
      const from = dayAt(e.clientX, e.clientY);
      if (el) el.style.pointerEvents = prev;
      if (!from) return;
      e.preventDefault();
      drag = { it, mode, el, x: e.clientX, y: e.clientY, on: false, from, to: from, off: it && it.t1 && from.min != null ? from.min - calMin(it.t1) : 0 };
      window.addEventListener('pointermove', moving);
      window.addEventListener('pointerup', end, { once: true });
    }
    function placeFor(d, at) {
      const it = d.it;
      if (!at) return null;
      if (d.mode === 'create') {
        if (at.day !== d.from.day || at.min == null) return { s: d.from.day, t1: calSnap(d.from.min - 7), t2: calSnap(d.from.min - 7) + 60 };
        const a = Math.floor(Math.min(d.from.min, at.min) / 15) * 15;
        const b = Math.ceil(Math.max(d.from.min, at.min) / 15) * 15;
        return { s: d.from.day, t1: a, t2: Math.max(a + 15, b) };
      }
      if (d.mode === 'resize') {
        const t1 = calMin(it.t1);
        const t2 = at.day === it.s && at.min != null ? Math.max(t1 + 15, Math.min(1439, calSnap(at.min))) : calMin(it.t2);
        return { s: it.s, t1, t2 };
      }
      if (at.min != null && it.src === 'event' && !calAllDay(it)) {
        const dur = calMin(it.t2) - calMin(it.t1);
        const t1 = Math.max(0, Math.min(1439 - dur, calSnap(at.min - d.off)));
        return { s: at.day, t1, t2: t1 + dur };
      }
      if (at.min != null && it.src === 'event' && !it.t1 && it.s === it.e) {
        const t1 = Math.max(0, Math.min(1380, calSnap(at.min - 30)));
        return { s: at.day, t1, t2: t1 + 60 };
      }
      return { s: dvAddDays(it.s, calDiff(d.from.day, at.day)) };
    }
    function moving(e) {
      const d = drag;
      if (!d) return;
      if (!d.on) {
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
        d.on = true;
        document.body.classList.add('cal-dragging');
        if (d.el) d.el.classList.add('is-drag');
      }
      const at = dayAt(e.clientX, e.clientY);
      if (at) d.to = at;
      $$('.is-over', main).forEach((x) => x.classList.remove('is-over'));
      const p = placeFor(d, d.to);
      if (!p) return;
      if (p.t1 != null && d.to.min != null) {
        const col = main.querySelector(`.calk__col[data-day="${p.s}"]`);
        if (col) {
          ghost.style.cssText = `top:${p.t1 * CAL_PX}px;height:${Math.max(14, (p.t2 - p.t1) * CAL_PX - 2)}px`;
          ghost.textContent = `${calH(calHM(p.t1))} – ${calH(calHM(p.t2))}`;
          if (ghost.parentNode !== col) col.append(ghost);
        }
      } else {
        ghost.remove();
        if (d.it) {
          const len = calDiff(d.it.s, d.it.e);
          for (let i = 0; i <= Math.min(len, 41); i += 1) $$(`[data-day="${dvAddDays(p.s, i)}"]:not(.calk__col)`, main).forEach((x) => x.classList.add('is-over'));
        }
      }
    }
    async function end() {
      window.removeEventListener('pointermove', moving);
      const d = drag;
      drag = null;
      document.body.classList.remove('cal-dragging');
      ghost.remove();
      $$('.is-over', main).forEach((x) => x.classList.remove('is-over'));
      if (!d) return;
      if (d.el) d.el.classList.remove('is-drag');
      if (d.mode === 'create') {
        swallowUntil = Date.now() + 350;
        // Un simple clic : une heure à partir du quart d'heure cliqué ; glisser : le créneau tracé
        const a = Math.min(1380, Math.floor(d.from.min / 15) * 15);
        const p = d.on ? placeFor(d, d.to) : { s: d.from.day, t1: a, t2: a + 60 };
        newEvent({ day: p.s, t1: p.t1, t2: p.t2 });
        return;
      }
      if (!d.on) return;
      swallowUntil = Date.now() + 350;
      const p = placeFor(d, d.to);
      if (p) apply(d.it, p);
    }
    async function apply(it, p) {
      if (it.src === 'task') {
        const t = it.task;
        if (p.s === t.due) return;
        const before = t.due;
        t.due = p.s;
        render();
        const { error } = await sb.from('team_tasks').update({ due: p.s, updated_at: new Date().toISOString() }).eq('id', t.id);
        if (error) { t.due = before; render(); toast(fr(error)); return; }
        toast(`Échéance de « ${excerpt(t.title, 40)} » : ${calFmt(p.s)}.`, true);
        return;
      }
      const ev = it.ev;
      const delta = calDiff(it.s, p.s);
      const ch = {};
      if (delta) {
        ch.start_day = dvAddDays(ev.start_day, delta);
        ch.end_day = dvAddDays(ev.end_day, delta);
        if (ev.repeat_until) ch.repeat_until = dvAddDays(ev.repeat_until, delta);
        if (ev.skip_days.length) ch.skip_days = ev.skip_days.map((s) => dvAddDays(s, delta));
      }
      if (p.t1 != null && (calHM(p.t1) !== (ev.start_time || '').slice(0, 5) || calHM(p.t2) !== (ev.end_time || '').slice(0, 5))) {
        ch.start_time = calHM(p.t1);
        ch.end_time = calHM(p.t2);
      }
      if (!Object.keys(ch).length) return;
      if (await patchEv(ev, ch) && ev.repeat && delta) toast('Événement répété : toute la série a été décalée.', true);
    }

    /* ---------- Enregistrer (tout de suite à l'écran, puis dans la base) ---------- */
    async function patchEv(ev, ch) {
      const before = { ...ev };
      const at = new Date().toISOString();
      Object.assign(ev, ch, { updated_at: at });
      render();
      const { error } = await sb.from('team_events').update({ ...ch, updated_at: at }).eq('id', ev.id);
      if (error) { Object.assign(ev, before); render(); toast(fr(error)); return false; }
      return true;
    }
    async function insertEv(row) {
      events.push(row);
      render();
      const { error } = await sb.from('team_events').insert(row);
      if (error) { events = events.filter((x) => x !== row); render(); toast(fr(error)); return false; }
      return true;
    }
    async function removeEv(ev) {
      const { error } = await sb.from('team_events').delete().eq('id', ev.id);
      if (error) { toast(fr(error)); return; }
      events = events.filter((x) => x !== ev);
      render();
      toast('Événement supprimé.', true);
    }

    /* ---------- Un événement (bandeau dans le mois et en haut de la semaine) ---------- */
    function bar(it, ws, we, style) {
      const timed = !calAllDay(it);
      const el = hx('button', {
        type: 'button', style, 'data-k': it.kind, 'data-key': it.key, title: tip(it),
        class: ['calb', timed ? 'calb--dot' : '', it.tentative ? 'is-tent' : '', it.done ? 'is-done' : '', it.late ? 'is-late' : '', it.s < ws ? 'is-l' : '', it.e > we ? 'is-r' : '', it.warn ? 'is-warn' : ''].filter(Boolean).join(' '),
        onclick: () => { if (!swallow()) openItem(it); },
      },
      timed ? hx('span', { class: 'calb__h', text: calH(it.t1) }) : null,
      hx('span', { class: 'calb__t', text: pre(it) + it.title }),
      it.warn ? hx('span', { class: 'calb__w', 'aria-label': it.warn, text: '!' }) : null);
      el.addEventListener('pointerdown', (e) => begin(e, it, 'move', el));
      return el;
    }
    // Les bandeaux d'une semaine, rangés sur des lignes sans se chevaucher ; au-delà de max : « +2 »
    function lanes(ws, n, items, max) {
      const we = dvAddDays(ws, n - 1);
      const rows = [];
      const placed = items.filter((it) => it.e >= ws && it.s <= we).sort(cmp).map((it) => {
        const a = Math.max(0, calDiff(ws, it.s));
        const b = Math.min(n - 1, calDiff(ws, it.e));
        let l = 0;
        while (rows[l] && rows[l].slice(a, b + 1).some(Boolean)) l += 1;
        rows[l] = rows[l] || Array(n).fill(false);
        for (let d = a; d <= b; d += 1) rows[l][d] = true;
        return { it, a, b, l };
      });
      const limit = rows.length > max ? max - 1 : rows.length;
      const more = Array(n).fill(0);
      placed.forEach((p) => { if (p.l >= limit) for (let d = p.a; d <= p.b; d += 1) more[d] += 1; });
      const nodes = placed.filter((p) => p.l < limit).map((p) => bar(p.it, ws, we, `grid-column:${p.a + 1}/${p.b + 2};grid-row:${p.l + 1}`));
      more.forEach((m, d) => {
        if (m) nodes.push(hx('button', { type: 'button', class: 'calw__more', style: `grid-column:${d + 1};grid-row:${limit + 1}`, onclick: () => go('jour', dvAddDays(ws, d)) }, `+${m}`));
      });
      return { nodes, rows: limit + (more.some(Boolean) ? 1 : 0) };
    }

    /* ---------- Vue mois ---------- */
    function monthView() {
      const first = `${cur.slice(0, 7)}-01`;
      const start = calMonday(first);
      const last = dvAddDays(calMonday(calMonthEnd(first)), 6);
      const nW = (calDiff(start, last) + 1) / 7;
      const items = itemsIn(start, last);
      const t0 = dvToday();
      const weeks = [];
      for (let w = 0; w < nW; w += 1) {
        const ws = dvAddDays(start, w * 7);
        const { nodes } = lanes(ws, 7, items, small() ? 3 : 4);
        const cells = Array.from({ length: 7 }, (_, d) => {
          const day = dvAddDays(ws, d);
          const h = hol(day);
          const n = Number(day.slice(8));
          return hx('div', {
            class: `calm__d${day.slice(0, 7) !== cur.slice(0, 7) ? ' is-out' : ''}${day === t0 ? ' is-today' : ''}${d >= 5 ? ' is-we' : ''}${h ? ' is-hol' : ''}`,
            'data-day': day,
            onclick: (e) => {
              if (swallow() || e.target.closest('button')) return;
              if (small()) go('jour', day); else newEvent({ day });
            },
          },
          hx('span', { class: 'calm__top' },
            hx('button', { type: 'button', class: 'calm__n', title: calCap(calFmt(day)), onclick: () => go('jour', day) }, n === 1 ? `${n} ${calFmt(day, { month: 'short' })}` : String(n)),
            h ? hx('span', { class: 'calm__hol', text: h }) : null,
            d === 0 ? hx('button', { type: 'button', class: 'calm__wk', title: `Voir la semaine ${calWeekNo(ws)}`, onclick: () => go('semaine', ws) }, `S${calWeekNo(ws)}`) : null));
        });
        weeks.push(hx('div', { class: 'calm__w' }, hx('div', { class: 'calm__bg' }, cells), hx('div', { class: 'calm__fg' }, nodes)));
      }
      return hx('div', { class: 'calm', style: `--weeks:${nW}` },
        hx('div', { class: 'calm__head', 'aria-hidden': 'true' }, CAL_DOW.map((d) => hx('span', { text: d }))),
        hx('div', { class: 'calm__body' }, weeks));
    }

    /* ---------- Vues semaine et jour : une grille d'heures ---------- */
    function cols(list) {
      const out = [];
      let group = [];
      let gEnd = -1;
      const flush = () => {
        const ends = [];
        group.forEach((g) => {
          let c = ends.findIndex((x) => x <= g.a);
          if (c < 0) { c = ends.length; ends.push(0); }
          ends[c] = g.b;
          g.col = c;
        });
        group.forEach((g) => { g.cols = ends.length; out.push(g); });
        group = [];
      };
      list.forEach((it) => {
        const a = calMin(it.t1);
        const b = Math.max(a + 20, calMin(it.t2));
        if (a >= gEnd) { flush(); gEnd = -1; }
        group.push({ it, a, b });
        gEnd = Math.max(gEnd, b);
      });
      flush();
      return out;
    }
    function block(g) {
      const { it, a, b, col } = g;
      const el = hx('button', {
        type: 'button', 'data-k': it.kind, 'data-key': it.key, title: tip(it),
        class: `cale${it.tentative ? ' is-tent' : ''}${it.warn ? ' is-warn' : ''}${b - a < 50 ? ' is-short' : ''}`,
        style: `top:${a * CAL_PX}px;height:${Math.max(16, (b - a) * CAL_PX - 2)}px;left:calc(${col} * (100% - 6px) / ${g.cols});width:calc((100% - 6px) * ${g.cols - col === 1 ? 1 / g.cols : Math.min(1.7 / g.cols, (g.cols - col) / g.cols)} - 2px);z-index:${2 + col}`,
        onclick: () => { if (!swallow()) openItem(it); },
      },
      hx('span', { class: 'cale__h', text: `${calH(it.t1)} – ${calH(it.t2)}` }),
      hx('span', { class: 'cale__t', text: (it.warn ? '⚠ ' : '') + it.title }),
      it.place ? hx('span', { class: 'cale__p', text: it.place }) : null,
      it.people.length ? hx('span', { class: 'cale__p', text: it.people.join(', ') }) : null);
      el.addEventListener('pointerdown', (e) => begin(e, it, 'move', el));
      const rs = hx('span', { class: 'cale__rs', 'aria-hidden': 'true' });
      rs.addEventListener('pointerdown', (e) => { e.stopPropagation(); begin(e, it, 'resize', el); });
      el.append(rs);
      return el;
    }
    function weekView(n) {
      const ws = n === 7 ? calMonday(cur) : cur;
      const we = dvAddDays(ws, n - 1);
      const items = itemsIn(ws, we);
      const t0 = dvToday();
      const days = Array.from({ length: n }, (_, d) => dvAddDays(ws, d));
      const strip = lanes(ws, n, items.filter(calAllDay), 5);
      const timed = items.filter((it) => !calAllDay(it));
      const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
      const col = (day) => {
        const el = hx('div', {
          class: `calk__col${day === t0 ? ' is-today' : ''}${calDow(day) >= 5 ? ' is-we' : ''}${hol(day) ? ' is-hol' : ''}`, 'data-day': day, 'data-timed': '1',
          onclick: (e) => {
            if (swallow() || e.target !== el) return;
            const m = calSnap((e.clientY - el.getBoundingClientRect().top) / CAL_PX - 15);
            newEvent({ day, t1: Math.max(0, Math.min(1380, m)), t2: Math.max(60, Math.min(1439, m + 60)) });
          },
        },
        cols(timed.filter((it) => it.s === day).sort(cmp)).map(block),
        day === t0 ? hx('div', { class: 'calk__now', style: `top:${nowMin * CAL_PX}px`, title: `Il est ${calH(calHM(nowMin))}` }) : null);
        el.addEventListener('pointerdown', (e) => { if (e.target === el) begin(e, null, 'create', null); });
        return el;
      };
      return hx('div', { class: `calk${n === 1 ? ' calk--day' : ''}`, style: `--n:${n}` },
        hx('div', { class: 'calk__head' },
          hx('span', { class: 'calk__gut', text: `S${calWeekNo(ws)}` }),
          days.map((day) => hx('button', { type: 'button', class: `calk__day${day === t0 ? ' is-today' : ''}${calDow(day) >= 5 ? ' is-we' : ''}`, onclick: () => go('jour', day), title: calCap(calFmt(day)) },
            hx('span', { text: calFmt(day, { weekday: n === 1 ? 'long' : 'short' }) }), hx('b', { text: String(Number(day.slice(8))) }), hol(day) ? hx('small', { text: hol(day) }) : null))),
        hx('div', { class: 'calk__all' },
          hx('span', { class: 'calk__gut', text: 'Journée' }),
          hx('div', { class: 'calk__lanes', style: `--rows:${Math.max(1, strip.rows)}` },
            days.map((day, d) => hx('div', {
              class: 'calk__slot', 'data-day': day, style: `grid-column:${d + 1};grid-row:1/span ${Math.max(1, strip.rows)}`,
              onclick: (e) => { if (!swallow() && e.target === e.currentTarget) newEvent({ day }); },
            })),
            strip.nodes)),
        hx('div', { class: 'calk__scroll', 'data-cal-scroll': '' },
          hx('div', { class: 'calk__grid', style: `height:${1440 * CAL_PX}px` },
            hx('div', { class: 'calk__hours', 'aria-hidden': 'true' }, Array.from({ length: 23 }, (_, h) => hx('span', { style: `top:${(h + 1) * 60 * CAL_PX}px`, text: `${h + 1}h` }))),
            days.map(col))));
    }

    /* ---------- Vue agenda : la liste des jours à venir ---------- */
    function agendaView() {
      const from = cur;
      const to = dvAddDays(from, agendaDays - 1);
      const items = itemsIn(from, to);
      const t0 = dvToday();
      const byDay = new Map();
      const add = (d, x) => { if (!byDay.has(d)) byDay.set(d, []); if (x) byDay.get(d).push(x); };
      items.forEach((it) => { for (let d = it.s < from ? from : it.s; d <= it.e && d <= to; d = dvAddDays(d, 1)) add(d, it); });
      if (!off.has('holiday')) for (let d = from; d <= to; d = dvAddDays(d, 1)) if (calHoliday(d)) add(d, null);
      const days = [...byDay.keys()].sort();
      const rel = (d) => (d === t0 ? 'Aujourd\'hui' : d === dvAddDays(t0, 1) ? 'Demain' : d === dvAddDays(t0, -1) ? 'Hier' : '');
      const row = (it, d) => {
        const len = calDiff(it.s, it.e);
        const time = calAllDay(it)
          ? (len ? `Jour ${calDiff(it.s, d) + 1}/${len + 1}` : 'Journée')
          : `${calH(it.t1)} – ${calH(it.t2)}`;
        const kind = it.src === 'event' ? CAL_KINDS[it.kind] : it.src === 'task' ? 'Tâche' : it.src === 'quote' ? `Devis ${it.quote.number}${it.tentative ? ' · pas encore accepté' : ''}` : 'Facture à encaisser';
        return hx('li', {}, hx('button', {
          type: 'button', class: `cala__r${it.done ? ' is-done' : ''}${it.late ? ' is-late' : ''}${it.tentative ? ' is-tent' : ''}`, 'data-k': it.kind, onclick: () => openItem(it),
        },
        hx('span', { class: 'cala__time', text: time }),
        hx('span', { class: 'cala__dot', 'aria-hidden': 'true' }),
        hx('span', { class: 'cala__main' },
          hx('span', { class: 'cala__t', text: pre(it) + it.title }),
          hx('span', { class: 'cala__m', text: [kind, it.place, it.people.length ? it.people.join(', ') : ''].filter(Boolean).join(' · ') }),
          it.warn ? hx('span', { class: 'cala__w', text: `⚠ ${it.warn}` }) : null)));
      };
      return hx('div', { class: 'cala' },
        days.length ? days.map((d) => hx('section', { class: `cala__day${d === t0 ? ' is-today' : ''}` },
          hx('h3', { class: 'cala__h' },
            hx('button', { type: 'button', class: 'cala__date', onclick: () => go('jour', d) },
              hx('b', { text: String(Number(d.slice(8))) }),
              hx('span', {}, calFmt(d, { weekday: 'long' }), hx('br'), calFmt(d, d.slice(0, 4) === t0.slice(0, 4) ? { month: 'long' } : { month: 'long', year: 'numeric' }))),
            rel(d) ? hx('em', { text: rel(d) }) : null,
            calHoliday(d) && !off.has('holiday') ? hx('small', { text: calHoliday(d) }) : null),
          hx('ol', { class: 'cala__l' }, byDay.get(d).sort((a, b) => Number(!calAllDay(a)) - Number(!calAllDay(b)) || String(a.t1 || '').localeCompare(String(b.t1 || '')) || cmp(a, b)).map((it) => row(it, d)))))
          : hx('p', { class: 'td__empty', text: query ? `Rien ne correspond à « ${query} » sur cette période.` : 'Rien de prévu sur cette période.' }),
        hx('button', { class: 'btn btn--ghost cala__more', type: 'button', onclick: () => { agendaDays += 60; render(); } }, `Afficher ${agendaDays + 60} jours`));
    }

    /* ---------- Navigation ---------- */
    function go(v, d) {
      view = v;
      cur = d;
      mini = d.slice(0, 7);
      if (v !== 'agenda') agendaDays = 60;
      persist();
      render(true);
    }
    function step(dir) {
      if (view === 'mois') cur = `${calShiftMonth(cur.slice(0, 7), dir)}-01`;
      else if (view === 'semaine') cur = dvAddDays(narrow() ? cur : calMonday(cur), dir * (narrow() ? 3 : 7));
      else if (view === 'jour') cur = dvAddDays(cur, dir);
      else cur = dvAddDays(cur, dir * 30);
      mini = cur.slice(0, 7);
      render(true);
    }
    function periodTitle() {
      if (view === 'mois') return calCap(calFmt(cur, { month: 'long', year: 'numeric' }));
      if (view === 'jour') return calCap(calFmt(cur, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
      if (view === 'agenda') return `À partir du ${calFmt(cur, { day: 'numeric', month: 'long', year: 'numeric' })}`;
      const n = narrow() ? 3 : 7;
      const a = n === 7 ? calMonday(cur) : cur;
      const b = dvAddDays(a, n - 1);
      const same = a.slice(0, 7) === b.slice(0, 7);
      return `${calFmt(a, same ? { day: 'numeric' } : { day: 'numeric', month: 'short' })} – ${calFmt(b, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    }

    /* ---------- Colonne de gauche : petit mois, personnes, calques, à venir, export ---------- */
    function miniCal() {
      const first = `${mini}-01`;
      const start = calMonday(first);
      const endD = dvAddDays(start, 41);
      const busy = new Set();
      itemsIn(start, endD).forEach((it) => {
        for (let d = it.s < start ? start : it.s; d <= it.e && d <= endD; d = dvAddDays(d, 1)) busy.add(d);
      });
      const t0 = dvToday();
      const selA = view === 'semaine' ? (narrow() ? cur : calMonday(cur)) : cur;
      const selB = view === 'semaine' ? dvAddDays(selA, narrow() ? 2 : 6) : view === 'jour' ? cur : null;
      return hx('div', { class: 'calmini' },
        hx('div', { class: 'calmini__h' },
          hx('button', { type: 'button', class: 'calmini__nav', 'aria-label': 'Mois précédent', onclick: () => { mini = calShiftMonth(mini, -1); renderSide(); } }, '‹'),
          hx('button', { type: 'button', class: 'calmini__m', onclick: () => go('mois', first) }, calCap(calFmt(first, { month: 'long', year: 'numeric' }))),
          hx('button', { type: 'button', class: 'calmini__nav', 'aria-label': 'Mois suivant', onclick: () => { mini = calShiftMonth(mini, 1); renderSide(); } }, '›')),
        hx('div', { class: 'calmini__g' },
          CAL_DOW.map((d) => hx('span', { class: 'calmini__dow', 'aria-hidden': 'true', text: d[0] })),
          Array.from({ length: 42 }, (_, i) => {
            const day = dvAddDays(start, i);
            const inSel = selB && day >= selA && day <= selB;
            return hx('button', {
              type: 'button', 'aria-label': calCap(calFmt(day)),
              class: `calmini__d${day.slice(0, 7) !== mini ? ' is-out' : ''}${day === t0 ? ' is-today' : ''}${inSel ? ' is-sel' : ''}${busy.has(day) ? ' is-busy' : ''}`,
              onclick: () => go(view === 'mois' ? 'jour' : view, day),
            }, String(Number(day.slice(8))));
          })));
    }
    function upcoming() {
      const t0 = dvToday();
      const list = itemsIn(t0, dvAddDays(t0, 30)).filter((it) => it.src === 'event' || (it.src === 'quote' && !it.tentative) || (it.src === 'task' && !it.done))
        .filter((it) => it.e >= t0).sort(cmp).slice(0, 6);
      return hx('section', { class: 'cal__box' },
        hx('h2', { class: 'cal__bh', text: 'À venir' }),
        list.length ? hx('ol', { class: 'calup' }, list.map((it) => hx('li', {}, hx('button', { type: 'button', class: 'calup__r', 'data-k': it.kind, onclick: () => openItem(it) },
          hx('span', { class: 'calup__d', text: `${it.s <= t0 ? 'Aujourd\'hui' : it.s === dvAddDays(t0, 1) ? 'Demain' : calCap(calFmt(it.s, { weekday: 'short', day: 'numeric', month: 'short' }))}${it.t1 && !calAllDay(it) ? ` · ${calH(it.t1)}` : ''}` }),
          hx('span', { class: 'calup__t', text: pre(it) + it.title })))))
          : hx('p', { class: 'cal__note', text: 'Rien de prévu dans les 30 prochains jours.' }));
    }
    function renderSide() {
      const chip = (k, l) => hx('button', { class: 'chip', type: 'button', 'aria-pressed': String(who === k), onclick: () => { who = k; persist(); render(); } }, l);
      put(side,
        miniCal(),
        hx('section', { class: 'cal__box' },
          hx('h2', { class: 'cal__bh', text: 'Qui' }),
          hx('div', { class: 'cal__chips', role: 'group', 'aria-label': 'Afficher le planning de' }, chip('all', 'Tout le monde'), team.map((n) => chip(n, n === me.name ? `${n} · moi` : n)))),
        hx('section', { class: 'cal__box' },
          hx('h2', { class: 'cal__bh', text: 'Calques' }),
          hx('ul', { class: 'cal__layers' }, CAL_LAYERS.map(([k, l]) => hx('li', {}, hx('label', { class: 'cal__layer', 'data-k': k },
            hx('input', { type: 'checkbox', checked: !off.has(k), onchange: (e) => { if (e.target.checked) off.delete(k); else off.add(k); persist(); render(); } }),
            hx('i', { 'aria-hidden': 'true' }), hx('span', { text: l })))))),
        upcoming(),
        hx('section', { class: 'cal__box' },
          hx('h2', { class: 'cal__bh', text: 'Dans votre agenda' }),
          hx('p', { class: 'cal__note', text: 'Les événements et les devis acceptés, pour Google Agenda, Apple Calendrier ou Outlook.' }),
          hx('button', { class: 'btn btn--ghost cal__exp', type: 'button', onclick: exportAll }, 'Télécharger (.ics)')),
        hx('details', { class: 'cal__note cal__keys' }, hx('summary', { text: 'Raccourcis clavier' }),
          hx('p', {}, hx('kbd', { text: '←' }), ' ', hx('kbd', { text: '→' }), ' avancer · ', hx('kbd', { text: 'T' }), ' aujourd\'hui · ',
            hx('kbd', { text: 'M' }), ' ', hx('kbd', { text: 'S' }), ' ', hx('kbd', { text: 'J' }), ' ', hx('kbd', { text: 'A' }), ' mois, semaine, jour, agenda · ', hx('kbd', { text: 'N' }), ' nouvel événement · ', hx('kbd', { text: '/' }), ' chercher')));
    }
    function exportAll() {
      const qs = quotes.filter((q) => q.event_date && ['accepted', 'invoiced', 'paid'].includes(q.status));
      calDownload(calIcs(events, qs), 'bordzz-calendrier.ics');
      toast(`${plural(events.length + qs.length, 'date exportée', 'dates exportées')}.`, true);
    }

    const search = hx('input', {
      type: 'search', class: 'cal__q', placeholder: 'Chercher…', 'aria-label': 'Chercher dans le calendrier', autocomplete: 'off',
      oninput: () => { query = search.value.trim().toLowerCase(); render(); },
    });
    put(tbar, search, hx('button', { class: 'btn btn--rec cal__new', type: 'button', onclick: () => newEvent({}) }, 'Nouvel événement'));

    function render(moved = false) {
      const sc = $('[data-cal-scroll]', main);
      if (sc && !moved) lastScroll = sc.scrollTop;
      const tools = hx('div', { class: 'cal__tools' },
        hx('div', { class: 'cal__nav' },
          hx('button', { class: 'chip', type: 'button', onclick: () => go(view, dvToday()) }, 'Aujourd\'hui'),
          hx('button', { class: 'chip cal__arrow', type: 'button', 'aria-label': 'Période précédente', onclick: () => step(-1) }, '‹'),
          hx('button', { class: 'chip cal__arrow', type: 'button', 'aria-label': 'Période suivante', onclick: () => step(1) }, '›'),
          hx('h2', { class: 'cal__period', 'aria-live': 'polite', text: periodTitle() })),
        hx('div', { class: 'cal__views', role: 'group', 'aria-label': 'Vue' },
          CAL_VIEWS.map(([k, l]) => hx('button', { class: 'tab', type: 'button', 'aria-pressed': String(view === k), onclick: () => go(k, view === 'mois' && k !== 'mois' && cur.slice(0, 7) === dvToday().slice(0, 7) ? dvToday() : cur) }, l))));
      const body = view === 'mois' ? monthView() : view === 'semaine' ? weekView(narrow() ? 3 : 7) : view === 'jour' ? weekView(1) : agendaView();
      put(main, tools, query ? hx('p', { class: 'cal__filtered' }, `Filtré sur « ${query} » · `, hx('button', { class: 'link', type: 'button', onclick: () => { search.value = ''; query = ''; render(); } }, 'effacer')) : null, body);
      main.dataset.view = view;
      history.replaceState(null, '', `?calendrier&v=${view}&d=${cur}${location.hash}`);
      renderSide();
      const ns = $('[data-cal-scroll]', main);
      if (ns) {
        if (!moved && lastScroll != null) ns.scrollTop = lastScroll;
        else {
          // On arrive vers 8 h, ou un peu avant le premier rendez-vous de la période
          const firsts = $$('.cale', ns).map((x) => parseFloat(x.style.top));
          const m = Math.min(8 * 60 * CAL_PX - 12, ...(firsts.length ? [Math.min(...firsts) - 30 * CAL_PX] : []));
          ns.scrollTop = Math.max(0, m);
        }
      }
    }

    /* ---------- La fenêtre d'un événement ---------- */
    const opt = (v, l, c) => hx('option', { value: v, selected: v === (c ?? '') }, l);
    const field = (label, input, cls = '') => hx('label', { class: `field field--paper ${cls}` }, hx('span', { text: label }), input);
    function newEvent({ day, t1, t2, from } = {}) {
      const d = day || (view === 'mois' ? (cur.slice(0, 7) === dvToday().slice(0, 7) ? dvToday() : `${cur.slice(0, 7)}-01`) : view === 'agenda' ? dvToday() : cur);
      openEvent({
        id: null, title: '', kind: 'tournage', start_day: d, end_day: d,
        start_time: t1 != null ? calHM(t1) : null, end_time: t2 != null ? calHM(t2) : null,
        place: '', notes: '', people: who !== 'all' ? [who] : [], repeat: '', repeat_until: null, skip_days: [], project_id: null, quote_id: null,
        ...(from || {}),
      });
    }
    function openEvent(ev, occ) {
      const isNew = !ev.id;
      const err = hx('small', { class: 'confirm__err', role: 'alert' });
      const warn = hx('p', { class: 'cald__warn', role: 'status', hidden: true });
      const title = hx('input', { type: 'text', name: 'title', maxlength: '200', required: true, value: ev.title, placeholder: 'Tournage du festival, réunion, rendu…' });
      const kinds = hx('div', { class: 'cald__kinds', role: 'radiogroup', 'aria-label': 'Type' }, Object.entries(CAL_KINDS).map(([k, l]) => hx('label', { class: 'cald__kind', 'data-k': k },
        hx('input', { type: 'radio', name: 'kind', value: k, checked: ev.kind === k, onchange: check }), hx('span', { text: l }))));
      const allday = hx('input', { type: 'checkbox', name: 'allday', checked: !ev.start_time });
      const sd = hx('input', { type: 'date', name: 'start_day', required: true, value: ev.start_day });
      const ed = hx('input', { type: 'date', name: 'end_day', required: true, value: ev.end_day });
      const st = hx('input', { type: 'time', name: 'start_time', step: '900', value: ev.start_time ? ev.start_time.slice(0, 5) : '10:00' });
      const et = hx('input', { type: 'time', name: 'end_time', step: '900', value: ev.end_time ? ev.end_time.slice(0, 5) : '11:00' });
      const times = [st, et];
      const syncAll = () => { times.forEach((x) => { x.hidden = allday.checked; x.disabled = allday.checked; }); check(); };
      allday.addEventListener('change', syncAll);
      // Changer le début garde la durée
      let lastSd = ev.start_day;
      let lastSt = st.value;
      sd.addEventListener('change', () => { if (isDay(sd.value) && isDay(lastSd) && isDay(ed.value)) ed.value = dvAddDays(ed.value, calDiff(lastSd, sd.value)); lastSd = sd.value; check(); });
      st.addEventListener('change', () => {
        if (st.value && lastSt && et.value && sd.value === ed.value) et.value = calHM(calMin(st.value) + Math.max(15, calMin(et.value) - calMin(lastSt)));
        lastSt = st.value;
        check();
      });
      [ed, et].forEach((x) => x.addEventListener('change', check));
      const place = hx('input', { type: 'text', name: 'place', maxlength: '200', value: ev.place || '', placeholder: 'Adresse ou nom du lieu' });
      const map = hx('a', { class: 'cald__map', target: '_blank', rel: 'noopener noreferrer', text: 'Voir sur la carte ↗' });
      const syncMap = () => { const v = place.value.trim(); map.hidden = !v; map.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v)}`; };
      place.addEventListener('input', syncMap);
      syncMap();
      const names = [...new Set([...team, ...(ev.people || [])])];
      const ppl = hx('div', { class: 'cald__ppl' }, names.map((n) => hx('label', { class: 'cald__p' },
        hx('input', { type: 'checkbox', name: 'people', value: n, checked: (ev.people || []).includes(n), onchange: check }), hx('span', { text: n }))));
      const rep = hx('select', { name: 'repeat' }, Object.entries(CAL_REPEAT).map(([k, l]) => opt(k, l, ev.repeat || '')));
      const until = hx('input', { type: 'date', name: 'repeat_until', value: ev.repeat_until || '' });
      const untilF = field('Jusqu\'au (facultatif)', until);
      untilF.hidden = !ev.repeat;
      rep.addEventListener('change', () => { untilF.hidden = !rep.value; });
      const projOpts = projects.filter((p) => !p.delivered_at || p.id === ev.project_id);
      const quoteOpts = quotes.filter((q) => !['cancelled', 'refused'].includes(q.status) || q.id === ev.quote_id);
      const proj = hx('select', { name: 'project_id' }, opt('', 'Aucun', ev.project_id || ''), projOpts.map((p) => opt(p.id, `${p.title} · ${p.client_name}`, ev.project_id || '')));
      const quo = hx('select', { name: 'quote_id' }, opt('', 'Aucun', ev.quote_id || ''), quoteOpts.map((q) => opt(q.id, `${q.number} · ${q.title || 'Sans titre'}`, ev.quote_id || '')));
      // Choisir un devis : on reprend son titre, son lieu, ses dates (si rien n'est encore rempli)
      quo.addEventListener('change', () => {
        const q = quoteById(quo.value);
        if (!q) return;
        if (!title.value.trim()) title.value = q.title || '';
        if (!place.value.trim() && q.event_place) { place.value = q.event_place; syncMap(); }
        if (isNew && q.event_date) { sd.value = q.event_date; ed.value = q.event_end && q.event_end > q.event_date ? q.event_end : q.event_date; lastSd = sd.value; }
        if (!proj.value && q.project_id && projOpts.some((p) => p.id === q.project_id)) proj.value = q.project_id;
        check();
      });
      const notes = hx('textarea', { name: 'notes', rows: '4', maxlength: '4000', placeholder: 'Matériel, contact sur place, horaires d\'arrivée, liens…', value: ev.notes || '' });
      const pj = ev.project_id && projects.find((p) => p.id === ev.project_id);
      const qq = ev.quote_id && quoteById(ev.quote_id);

      function check() {
        const s = sd.value;
        const e = ed.value || s;
        if (!isDay(s) || !isDay(e) || e < s) { warn.hidden = true; return; }
        const timed = !allday.checked && st.value && et.value;
        const people = $$('input[name="people"]:checked', form).map((x) => x.value);
        const kind = ($('input[name="kind"]:checked', form) || {}).value || 'autre';
        const draft = { src: 'event', kind, s, e, t1: timed ? st.value : null, t2: timed ? et.value : null, people, ev: { id: ev.id || 'new' } };
        const pool = build(s, e);
        const cs = clashes(draft, pool);
        const off2 = cs.filter((c) => c.off);
        const busy = cs.filter((c) => !c.off);
        const lines = [
          ...off2.map((c) => `${c.both.join(', ')} ${c.both.length > 1 ? 'sont indisponibles' : 'est indisponible'} (« ${c.y.title} », ${calWhen(c.y.ev, c.y.occ).toLowerCase()}).`),
          ...busy.map((c) => `${c.both.join(', ')} ${c.both.length > 1 ? 'sont' : 'est'} déjà sur « ${c.y.title} » (${calWhen(c.y.ev, c.y.occ).toLowerCase()}).`),
        ];
        // Le même jour qu'un devis accepté sans événement : petit rappel
        warn.hidden = !lines.length;
        put(warn, lines.length ? [hx('b', { text: 'Attention · ' }), lines.join(' ')] : null);
      }

      put(form,
        hx('p', { class: 'cald__kick', text: isNew ? 'Nouvel événement' : `${CAL_KINDS[ev.kind] || 'Événement'}${ev.repeat ? ` · ${CAL_REPEAT[ev.repeat].toLowerCase()}` : ''}` }),
        hx('h2', { id: 'cald-title', class: 'sr-only', text: isNew ? 'Nouvel événement' : ev.title }),
        field('Titre', title, 'field--wide'),
        hx('div', { class: 'field field--paper field--wide' }, hx('span', { text: 'Type' }), kinds),
        hx('div', { class: 'cald__when' },
          hx('label', { class: 'cald__all' }, allday, hx('span', { text: 'Toute la journée' })),
          hx('div', { class: 'cald__row' }, hx('span', { class: 'cald__lbl', text: 'Début' }), sd, st),
          hx('div', { class: 'cald__row' }, hx('span', { class: 'cald__lbl', text: 'Fin' }), ed, et),
          hx('span', { class: 'tkd__quick' },
            hx('button', { class: 'link', type: 'button', onclick: () => { ed.value = sd.value; check(); } }, 'un jour'),
            hx('button', { class: 'link', type: 'button', onclick: () => { if (isDay(sd.value)) ed.value = dvAddDays(sd.value, 1); check(); } }, 'deux jours'),
            hx('button', { class: 'link', type: 'button', onclick: () => { if (isDay(sd.value)) ed.value = dvAddDays(sd.value, 2); check(); } }, 'trois jours'),
            hx('button', { class: 'link', type: 'button', onclick: () => { allday.checked = false; st.value = '09:00'; et.value = '18:00'; lastSt = st.value; syncAll(); } }, '9h – 18h'),
            hx('button', { class: 'link', type: 'button', onclick: () => { allday.checked = false; st.value = '14:00'; et.value = '15:00'; lastSt = st.value; syncAll(); } }, 'une heure'))),
        warn,
        hx('div', { class: 'field field--paper field--wide' }, hx('span', {}, 'Qui ', hx('i', { text: '(personne de coché = toute l\'équipe)' })), ppl),
        hx('div', { class: 'newp__grid' },
          hx('div', { class: 'field field--paper' }, hx('span', { text: 'Lieu' }), place, map),
          hx('div', {}, field('Répéter', rep), untilF),
          field('Projet', proj),
          field('Devis', quo)),
        field('Notes', notes, 'field--wide'),
        pj || qq ? hx('p', { class: 'dlg__p tkd__links' },
          pj ? hx('a', { href: `?p=${pj.id}` }, 'Ouvrir le projet →') : null,
          qq ? hx('a', { href: `?devis=${qq.id}` }, `Ouvrir le devis ${qq.number} →`) : null) : null,
        ev.repeat && !isNew ? hx('p', { class: 'dlg__p tkd__by', text: `Événement répété depuis le ${calFmt(ev.start_day, { day: 'numeric', month: 'long', year: 'numeric' })} : les changements valent pour toute la série.` }) : null,
        !isNew ? hx('p', { class: 'dlg__p tkd__by', text: `Créé${ev.created_by ? ` par ${ev.created_by}` : ''} le ${dvWhen(ev.created_at)}.` }) : null,
        err,
        hx('div', { class: 'confirm__actions tkd__acts cald__acts' },
          !isNew ? hx('button', { class: 'btn btn--danger', type: 'button', onclick: () => askRemove(ev, occ) }, 'Supprimer') : null,
          !isNew ? hx('button', { class: 'link cald__ics', type: 'button', title: 'Télécharger un fichier .ics de cet événement', onclick: () => calDownload(calIcs([ev], []), `bordzz-${ev.start_day}.ics`) }, '.ics') : null,
          !isNew ? hx('button', { class: 'link cald__dup', type: 'button', onclick: () => duplicate(ev) }, 'Dupliquer') : null,
          hx('button', { class: 'btn btn--ghost', value: 'cancel', formnovalidate: true }, 'Annuler'),
          hx('button', { class: 'btn btn--rec', type: 'button', onclick: () => save(ev, err) }, isNew ? 'Ajouter' : 'Enregistrer')));
      title.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(ev, err); } });
      syncAll();
      if (!dlg.open) dlg.showModal();
      title.focus();
      if (!isNew) history.replaceState(null, '', `${location.pathname}${location.search}#e${ev.id}`);
    }
    function duplicate(ev) {
      const { id, created_at, updated_at, created_by, ...rest } = ev;
      openEvent({ ...rest, id: null, skip_days: [], title: ev.title });
      toast('Copie prête : changez la date, puis « Ajouter ».', true);
    }
    async function save(ev, err) {
      const fd = new FormData(form);
      const msg = (m) => { err.textContent = m; };
      const title = String(fd.get('title') || '').trim().replace(/\s+/g, ' ').slice(0, 200);
      if (!title) return msg('Il faut un titre.');
      const all = !!fd.get('allday');
      const row = {
        title,
        kind: String(fd.get('kind') || 'autre'),
        start_day: String(fd.get('start_day') || ''),
        end_day: String(fd.get('end_day') || '') || String(fd.get('start_day') || ''),
        start_time: all ? null : String(fd.get('start_time') || '') || null,
        end_time: all ? null : String(fd.get('end_time') || '') || null,
        place: String(fd.get('place') || '').trim().slice(0, 200),
        notes: String(fd.get('notes') || '').trim().slice(0, 4000),
        people: fd.getAll('people').map(String),
        repeat: String(fd.get('repeat') || ''),
        repeat_until: String(fd.get('repeat') || '') ? (String(fd.get('repeat_until') || '') || null) : null,
        project_id: String(fd.get('project_id') || '') || null,
        quote_id: String(fd.get('quote_id') || '') || null,
      };
      if (!isDay(row.start_day) || !isDay(row.end_day)) return msg('Indiquez les dates de début et de fin.');
      if (row.end_day < row.start_day) return msg('La fin est avant le début.');
      if (calDiff(row.start_day, row.end_day) > 366) return msg('Un événement dure au plus un an.');
      if (!all && (!row.start_time || !row.end_time)) return msg('Indiquez les heures, ou cochez « Toute la journée ».');
      if (!all && row.start_day === row.end_day && calMin(row.end_time) <= calMin(row.start_time)) return msg('L\'heure de fin est avant l\'heure de début.');
      if (row.repeat_until && row.repeat_until < row.start_day) return msg('La répétition s\'arrête avant le premier jour.');
      if (!row.repeat) row.skip_days = [];
      dlg.close();
      if (!ev.id) {
        const at = new Date().toISOString();
        const ok = await insertEv({ id: crypto.randomUUID(), ...row, skip_days: [], created_by: me.name || '', created_at: at, updated_at: at });
        if (ok) toast(`« ${excerpt(title, 40)} » ajouté au calendrier.`, true);
      } else {
        await patchEv(ev, row);
      }
    }
    function askRemove(ev, occ) {
      if (!ev.repeat || !occ) {
        if (!window.confirm(`Supprimer « ${ev.title} » ? C'est définitif.`)) return;
        dlg.close();
        removeEv(ev);
        return;
      }
      // Événement répété : ce jour-là seulement, ou toute la série
      const acts = $('.cald__acts', form);
      put(acts,
        hx('span', { class: 'cald__ask', text: 'Supprimer :' }),
        hx('button', { class: 'btn btn--ghost', type: 'button', onclick: async () => { dlg.close(); if (await patchEv(ev, { skip_days: [...ev.skip_days, occ].sort() })) toast(`Retiré le ${calFmt(occ)}.`, true); } }, `Le ${calFmt(occ, { day: 'numeric', month: 'short' })} seulement`),
        hx('button', { class: 'btn btn--danger', type: 'button', onclick: () => { if (!window.confirm(`Supprimer toute la série « ${ev.title} » ? C'est définitif.`)) return; dlg.close(); removeEv(ev); } }, 'Toute la série'),
        hx('button', { class: 'btn btn--ghost', value: 'cancel', formnovalidate: true }, 'Annuler'));
    }

    /* ---------- La fenêtre d'une tâche, d'un devis, d'une facture (lecture, avec un lien) ---------- */
    function openItem(it) {
      if (it.src === 'event') { openEvent(it.ev, it.occ); return; }
      const p = (text, cls = '') => hx('p', { class: `dlg__p ${cls}`, text });
      let kick = '';
      let lines = [];
      let acts = [];
      if (it.src === 'task') {
        const t = it.task;
        kick = `Tâche${t.label && TK_LABELS[t.label] ? ` · ${TK_LABELS[t.label]}` : ''}`;
        lines = [
          p(`Échéance : ${calFmt(t.due, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${it.late ? ' · en retard' : ''}`, it.late ? 'cald__late' : ''),
          p(`Pour : ${t.assignee || 'personne en particulier'} · colonne « ${(TK_COLS.find(([k]) => k === t.status) || [, ''])[1]} »`),
          t.notes ? p(excerpt(t.notes, 400), 'cald__notes') : null,
          p('Glissez la tâche sur un autre jour du calendrier pour changer son échéance.', 'tkd__by'),
        ];
        acts = [
          hx('button', {
            class: 'btn btn--ghost', type: 'button',
            onclick: async () => {
              const done = t.status !== 'done';
              const ch = { status: done ? 'done' : 'todo', done_at: done ? new Date().toISOString() : null, updated_at: new Date().toISOString() };
              dlg.close();
              const before = { ...t };
              Object.assign(t, ch);
              render();
              const { error } = await sb.from('team_tasks').update(ch).eq('id', t.id);
              if (error) { Object.assign(t, before); render(); toast(fr(error)); }
            },
          }, t.status === 'done' ? 'Remettre à faire' : 'Marquer comme faite'),
          hx('a', { class: 'btn btn--rec', href: `?taches#t${t.id}` }, 'Ouvrir la carte'),
        ];
      } else if (it.src === 'quote') {
        const q = it.quote;
        kick = `Devis ${q.number} · ${(DV_STATUS[q.status] || [q.status])[0]}`;
        lines = [
          p(calWhen({ start_day: it.s, end_day: it.e })),
          q.event_place ? p(`Lieu : ${q.event_place}`) : null,
          q.event_note ? p(q.event_note) : null,
          clientOf(q) ? p(`Client : ${clientOf(q)}`) : null,
          it.tentative ? p('Le devis n\'est pas encore accepté : la date n\'est pas confirmée.', 'cald__late') : null,
          p('Cette date vient du devis : pour la changer, modifiez le devis. Pour prévoir l\'équipe, le matériel et les horaires, créez un événement.', 'tkd__by'),
        ];
        const linked = events.find((ev) => ev.quote_id === q.id);
        acts = [
          linked ? hx('button', { class: 'btn btn--ghost', type: 'button', onclick: () => openEvent(linked) }, 'Voir l\'événement lié')
            : hx('button', { class: 'btn btn--ghost', type: 'button', onclick: () => newEvent({ from: { title: q.title || '', start_day: q.event_date, end_day: it.e, place: q.event_place || '', quote_id: q.id, project_id: projects.some((x) => x.id === q.project_id) ? q.project_id : null, notes: q.event_note || '' } }) }, 'Créer un événement'),
          hx('a', { class: 'btn btn--rec', href: `?devis=${q.id}` }, 'Ouvrir le devis'),
        ];
      } else {
        const i = it.inv;
        const q = quoteById(i.quote_id);
        kick = DV_KIND[i.kind] || 'Facture';
        lines = [
          p(`${eur(i.total)} à recevoir le ${calFmt(i.due, { day: 'numeric', month: 'long', year: 'numeric' })}${it.late ? ' · en retard' : ''}`, it.late ? 'cald__late' : ''),
          q ? p(`${q.number} · ${q.title || 'Sans titre'}${clientOf(q) ? ` · ${clientOf(q)}` : ''}`) : null,
        ];
        acts = [hx('a', { class: 'btn btn--rec', href: `?devis=${i.quote_id}` }, 'Ouvrir le devis')];
      }
      put(form,
        hx('p', { class: 'cald__kick', 'data-k': it.kind, text: kick }),
        hx('h2', { id: 'cald-title', class: 'cald__h', text: it.src === 'invoice' ? it.inv.number : it.src === 'quote' ? (it.quote.title || 'Sans titre') : it.task.title }),
        lines,
        hx('div', { class: 'confirm__actions cald__acts' }, hx('button', { class: 'btn btn--ghost', value: 'cancel', formnovalidate: true }, 'Fermer'), acts));
      if (!dlg.open) dlg.showModal();
    }
    dlg.addEventListener('close', () => {
      if (/^#e/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
    });

    /* ---------- Clavier ---------- */
    document.addEventListener('keydown', (e) => {
      if (dlg.open || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) {
        if (e.key === 'Escape' && e.target === search) { search.value = ''; query = ''; search.blur(); render(); }
        return;
      }
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (k === 'ArrowLeft') step(-1);
      else if (k === 'ArrowRight') step(1);
      else if (k === 't') go(view, dvToday());
      else if (k === 'm') go('mois', cur);
      else if (k === 's') go('semaine', cur);
      else if (k === 'j') go('jour', cur);
      else if (k === 'a') go('agenda', cur);
      else if (k === 'n') newEvent({});
      else if (k === '/') search.focus();
      else return;
      e.preventDefault();
    });

    render(true);
    // Arrivée sur un événement précis (#e…, depuis « À faire »)
    const target = /^#e([0-9a-f-]{36})$/i.exec(location.hash);
    const tev = target && events.find((x) => x.id === target[1]);
    if (tev) openEvent(tev, isDay(params.get('d')) ? params.get('d') : tev.start_day);
    // Retour sur l'onglet : on recharge (les autres ont peut-être changé le planning)
    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState !== 'visible' || dlg.open || drag) return;
      try { await load(); render(); } catch (e) { /* on garde l'affichage */ }
    });
    // L'heure avance : la ligne rouge suit (et le jour change à minuit)
    setInterval(() => { if (!dlg.open && !drag && document.visibilityState === 'visible' && view !== 'mois' && view !== 'agenda') render(); }, 5 * 60000);
  }

  /* ---------- Demandes reçues par le formulaire du site ---------- */
  async function startRequests(sb, me) {
    show('demandes');
    document.title = 'Demandes du site · Espace équipe BORDZZ';
    const body = $('[data-rq]');
    let T;
    try { T = await teamLoad(sb, me); } catch (e) { put(body, hx('p', { class: 'st__state', text: fr(e) })); return; }
    navCounts(T);
    // La colonne « traitée » arrive avec la mise à jour de schema.sql : sans elle, la page marche quand même
    const ready = !T.requests.length || Object.hasOwn(T.requests[0], 'handled_at');
    let filter = 'open';
    const FILT = [['open', 'À traiter', rqOpen], ['done', 'Traitées', (r) => !rqOpen(r)], ['all', 'Toutes', () => true]];
    async function mark(r, done) {
      const patch = { handled_at: done ? new Date().toISOString() : null, handled_by: done ? me.name : null };
      const { error } = await sb.from('contact_requests').update(patch).eq('id', r.id);
      if (error) { toast(fr(error)); return false; }
      Object.assign(r, patch);
      navCounts(T);
      render();
      toast(done ? 'Demande marquée comme traitée.' : 'Demande remise à traiter.', true);
      return true;
    }
    async function remove(r) {
      if (!window.confirm(`Supprimer la demande de ${r.name} ? C'est définitif.`)) return;
      const { error } = await sb.from('contact_requests').delete().eq('id', r.id);
      if (error) { toast(fr(error)); return; }
      T.requests = T.requests.filter((x) => x !== r);
      navCounts(T);
      render();
    }
    async function toQuote(r) {
      try {
        sessionStorage.setItem('bz-dv-prefill', JSON.stringify({
          name: r.name, email: r.email, place: r.place, date: r.event_date, message: r.message,
          title: r.kind && r.kind !== 'autre' ? RQ_KIND[r.kind] || '' : '',
        }));
      } catch (e) { /* rien */ }
      if (ready && rqOpen(r)) await mark(r, true);
      location.href = '?devis=nouveau';
    }
    function card(r) {
      const meta = [RQ_KIND[r.kind] || r.kind, r.event_date ? `date : ${r.event_date}` : '', r.place ? `lieu : ${r.place}` : '', r.lang === 'en' ? 'écrite en anglais' : ''].filter(Boolean);
      return hx('li', { class: `rqc${rqOpen(r) ? ' is-open' : ''}`, id: `d${r.id}` },
        hx('div', { class: 'rqc__head' },
          hx('b', { class: 'rqc__name', text: r.name }),
          hx('a', { class: 'rqc__mail', href: `mailto:${r.email}`, text: r.email }),
          hx('span', { class: 'rqc__at', text: `reçue le ${dvWhen(r.at)}` })),
        meta.length ? hx('p', { class: 'rqc__meta', text: meta.join(' · ') }) : null,
        hx('p', { class: 'rqc__msg', text: r.message }),
        r.handled_at ? hx('p', { class: 'rqc__done', text: `✓ Traitée le ${dvWhen(r.handled_at)}${r.handled_by ? ` par ${r.handled_by}` : ''}` }) : null,
        hx('div', { class: 'rqc__acts' },
          hx('a', { class: `btn ${rqOpen(r) ? 'btn--rec' : 'btn--ghost'}`, href: `mailto:${r.email}?subject=${encodeURIComponent('BORDZZ · votre demande')}` }, 'Répondre par mail'),
          hx('button', { class: 'btn btn--ghost', type: 'button', onclick: () => toQuote(r) }, 'Préparer le devis'),
          ready ? hx('button', { class: 'btn btn--ghost', type: 'button', onclick: () => mark(r, rqOpen(r)) }, rqOpen(r) ? 'Marquer traitée' : 'Remettre à traiter') : null,
          hx('button', { class: 'link rqc__del', type: 'button', onclick: () => remove(r) }, 'Supprimer')));
    }
    function render() {
      const rows = T.requests.filter((FILT.find((f) => f[0] === filter) || FILT[2])[2]);
      put(body,
        ready
          ? hx('div', { class: 'st__periods rq__filters', role: 'group', 'aria-label': 'Filtre' }, FILT.map(([k, l, fn]) => hx('button', {
            class: 'chip', type: 'button', 'aria-pressed': String(k === filter), onclick: () => { filter = k; render(); },
          }, `${l} · ${T.requests.filter(fn).length}`)))
          : hx('p', { class: 'dve__lock is-warn', text: 'Pour marquer les demandes comme traitées, relancez supabase/schema.sql dans Supabase (SQL Editor).' }),
        rows.length
          ? hx('ol', { class: 'rql' }, rows.map(card))
          : hx('p', { class: 'td__empty', text: filter === 'open' && ready ? 'Aucune demande à traiter.' : 'Aucune demande pour l\'instant.' }),
        hx('p', { class: 'pf__note', text: 'Chaque demande arrive aussi par mail à la boîte de l\'équipe. « Préparer le devis » ouvre un nouveau devis avec le nom, l\'email et le lieu déjà remplis. L\'adresse IP de l\'envoi est effacée au bout de 30 jours.' }));
    }
    if (!ready) filter = 'all';
    render();
    const target = location.hash && document.getElementById(location.hash.slice(1));
    if (target) { target.classList.add('is-target'); target.scrollIntoView({ block: 'center' }); }
  }

  /* ======================================================================
     PORTFOLIO DU SITE (équipe) : ajouter, modifier, retirer, réordonner les
     projets de bordzz.fr. Les fichiers passent par un dépôt temporaire
     (Supabase), puis la fonction « portfolio » les publie sur GitHub.
     ====================================================================== */
  const PF_CATS = { aftermovie: 'Aftermovie', clip: 'Clip', festival: 'Festival', concert: 'Concert', sport: 'Sport', photo: 'Photo' };
  const PF_MAX_PHOTOS = 60;
  const PF_MAX = 25 * 1048576;
  const PF_DRAFT = 'bz-portfolio-draft-v1';
  const PF_LINK = /^https:\/\/(www\.)?(youtube\.com|youtu\.be|vimeo\.com|player\.vimeo\.com)\/[^\s"<>]+$/i;
  const pfWait = (ms) => new Promise((r) => setTimeout(r, ms));
  const pfSize = (b) => (b >= 1e9 ? `${(b / 1073741824).toFixed(1)} Go` : `${(b / 1048576).toFixed(b >= 1e8 ? 0 : 1)} Mo`).replace('.', ',');
  const pfIsPath = (s) => typeof s === 'string' && s.startsWith('assets/');
  // Juste après une publication, GitHub Pages met environ une minute à servir les nouveaux fichiers :
  // en attendant, on les prend directement dans le dépôt GitHub (public), où ils existent déjà
  const PF_RAW = 'https://raw.githubusercontent.com/bordzzasso/bordzz/main/';
  const pfRaw = (url) => { const m = String(url || '').match(/\/(assets\/[^?#]+)/); return m ? PF_RAW + m[1] : null; };
  function pfImgFallback(img) {
    img.addEventListener('error', () => {
      const raw = pfRaw(img.src);
      if (raw && !img.src.startsWith(PF_RAW)) img.src = raw;
    });
  }

  // Accès au serveur : en ligne (Supabase + fonction « portfolio »)
  function pfLive(sb) {
    async function call(body) {
      const { data, error } = await sb.functions.invoke('portfolio', { body });
      if (error) {
        // Le message de la fonction elle-même, sinon on explique ce qui coince
        let msg = error.message || '';
        const status = error.context && error.context.status;
        let fromServer = false;
        try { const j = await error.context.json(); if (j && j.error) { msg = j.error; fromServer = true; } } catch (e) { /* rien */ }
        if (!fromServer) {
          if (status === 404) msg = 'La fonction « portfolio » est introuvable : déployez-la dans Supabase (Edge Functions), sous ce nom exact.';
          else if (status === 401) msg = 'La fonction « portfolio » refuse la connexion : dans Supabase, ouvrez-la et désactivez « Verify JWT » (la fonction vérifie elle-même que vous êtes de l\'équipe).';
          else if (/Failed to send a request|Failed to fetch|FunctionsFetchError/i.test(msg)) msg = 'La fonction « portfolio » ne répond pas : est-elle bien déployée dans Supabase (Edge Functions) ?';
        }
        throw new Error(msg);
      }
      return data;
    }
    return {
      list: () => call({ action: 'list' }),
      async upload(blob, kind, name, onProgress) {
        const jpg = kind === 'image' || kind === 'photo';
        const path = `${crypto.randomUUID()}/${name}.${jpg ? 'jpg' : 'mp4'}`;
        await loadScript(TUS_JS);
        const { data: { session } } = await sb.auth.getSession();
        if (!session) throw new Error('Votre session a expiré : reconnectez-vous.');
        const host = E.supabaseUrl.replace(/\.supabase\.co\/?$/, '.storage.supabase.co');
        await new Promise((resolve, reject) => {
          const up = new window.tus.Upload(blob, {
            endpoint: `${host}/storage/v1/upload/resumable`,
            retryDelays: [0, 3000, 5000, 10000, 20000],
            headers: { authorization: `Bearer ${session.access_token}`, apikey: E.supabaseKey, 'x-upsert': 'true' },
            uploadDataDuringCreation: true,
            removeFingerprintOnSuccess: true,
            storeFingerprintForResuming: false,
            metadata: { bucketName: 'portfolio-inbox', objectName: path, contentType: jpg ? 'image/jpeg' : 'video/mp4', cacheControl: '60' },
            chunkSize: 6 * 1024 * 1024,
            onProgress: (a, b) => onProgress && onProgress(b ? a / b : 0),
            onSuccess: resolve,
            onError: (e) => {
              const m = String((e && e.message) || e);
              if (/row-level security|403|Unauthorized/i.test(m)) reject(new Error('Le dépôt temporaire refuse le fichier : relancez supabase/schema.sql dans Supabase.'));
              else if (/413|too large|exceeded/i.test(m)) reject(new Error('Fichier trop lourd (25 Mo au plus).'));
              else reject(new Error(`Envoi interrompu : ${m.slice(0, 160)}`));
            },
          });
          up.start();
        });
        return call({ action: 'stage', path, kind });
      },
      save: (base, projects) => call({ action: 'save', base, projects }),
    };
  }

  // Essai sur l'ordinateur (127.0.0.1, ?portfolio&mock) : rien ne part, tout est simulé
  function pfMock() {
    window.__pfBlobs = [];
    return {
      async list() {
        if (window.__pfLive) return JSON.parse(JSON.stringify(window.__pfLive));
        const kept = localStorage.getItem('bz-pf-mock-live');
        if (kept) return JSON.parse(kept);
        const j = await (await fetch('../data/portfolio.json', { cache: 'no-store' })).json();
        return { base: 'essai-0', projects: j.projects };
      },
      async upload(blob, kind, name, onProgress) {
        for (let i = 1; i <= 8; i += 1) { if (onProgress) onProgress(i / 8); await pfWait(30); }
        window.__pfBlobs.push({ kind, name, blob });
        return { blob: (window.__pfBlobs.length.toString(16)).padStart(40, 'a'), size: blob.size };
      },
      async save(base, projects) {
        window.__pfSaved = projects;
        window.__pfLive = { base: `essai-${Date.now()}`, projects: JSON.parse(JSON.stringify(projects)).map((p, i) => ({ ...p, id: p.id || `nouveau-${i}` })) };
        return { ok: true, commit: 'essai', message: 'Portfolio : essai (rien n\'est parti)' };
      },
    };
  }

  /* Vignettes et aperçus fabriqués dans le navigateur */
  function pfLoadVideo(src, retry = true) {
    return new Promise((resolve, reject) => {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      const raw = !String(src).startsWith(PF_RAW) ? null : src;
      if (raw) v.crossOrigin = 'anonymous';
      v.style.cssText = 'position:fixed;left:-10000px;top:0;width:320px;height:180px;opacity:0;pointer-events:none';
      v.addEventListener('loadeddata', () => resolve(v), { once: true });
      v.addEventListener('error', () => {
        v.remove();
        const alt = retry && String(src).startsWith('../assets/') ? pfRaw(src) : null;
        if (alt) pfLoadVideo(alt, false).then(resolve, reject);
        else reject(new Error('Cette vidéo ne se lit pas dans le navigateur : exportez-la en MP4 (H.264).'));
      }, { once: true });
      v.src = src;
      document.body.append(v);
    });
  }
  function pfSeek(v, t) {
    return new Promise((resolve) => {
      const target = Math.max(0, Math.min(t, (v.duration || t) - 0.05));
      if (Math.abs(v.currentTime - target) < 0.02 && v.readyState >= 2) { resolve(); return; }
      v.addEventListener('seeked', () => resolve(), { once: true });
      v.currentTime = target;
    });
  }
  // Partie de l'image à garder pour remplir un cadre w × h (comme « object-fit: cover »)
  function pfCrop(sw, sh, w, h) {
    const r = w / h;
    if (sw / sh > r) { const cw = sh * r; return [(sw - cw) / 2, 0, cw, sh]; }
    const ch = sw / r;
    return [0, (sh - ch) / 2, sw, ch];
  }
  function pfDraw(src, sw, sh, w, h, canvas) {
    const c = canvas || document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d').drawImage(src, ...pfCrop(sw, sh, w, h), 0, 0, w, h);
    return c;
  }
  const pfJpeg = (c, q = 0.82) => new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', q));
  async function pfFrame(v, t, w, h) {
    await pfSeek(v, t);
    return pfDraw(v, v.videoWidth, v.videoHeight, w, h);
  }
  async function pfImageFile(file, w, h) {
    const bmp = await createImageBitmap(file);
    return pfDraw(bmp, bmp.width, bmp.height, w, h);
  }
  // Une photo du projet : redressée, ramenée à 2400 px de côté au plus, en JPEG de moins de 4 Mo
  async function pfPhoto(file, side = 2400, quality = 0.86) {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) {
      throw new Error(`« ${file.name} » ne s'ouvre pas dans ce navigateur : exportez-la en JPEG.`);
    }
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * k);
    const h = Math.round(bmp.height * k);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d').drawImage(bmp, 0, 0, w, h);
    let blob = await pfJpeg(c, quality);
    for (const q of [0.78, 0.7, 0.6]) { if (blob.size <= 3.8 * 1048576) break; blob = await pfJpeg(c, q); }
    const tk = 240 / Math.max(w, h);
    const t = document.createElement('canvas');
    t.width = Math.round(w * tk);
    t.height = Math.round(h * tk);
    t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
    if (bmp.close) bmp.close();
    return { blob, w, h, thumb: t.toDataURL('image/jpeg', 0.7), canvas: c };
  }
  const PF_REC = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4']
    .find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
  // Aperçu animé : 6 secondes, 640 × 360, muet (comme ceux du site)
  async function pfPreview(v, start, onProgress) {
    if (!PF_REC) return null;
    const seconds = 6;
    const dur = v.duration || 0;
    await pfSeek(v, Math.max(0, Math.min(start, dur - seconds - 0.2)));
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 360;
    const ctx = c.getContext('2d');
    const crop = pfCrop(v.videoWidth, v.videoHeight, 640, 360);
    const draw = () => ctx.drawImage(v, ...crop, 0, 0, 640, 360);
    draw();
    const stream = c.captureStream(30);
    const rec = new MediaRecorder(stream, { mimeType: PF_REC, videoBitsPerSecond: 900000 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    let running = true;
    const loop = () => {
      if (!running) return;
      draw();
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(loop);
      else requestAnimationFrame(loop);
    };
    rec.start(250);
    await v.play();
    loop();
    const t0 = performance.now();
    await new Promise((resolve) => {
      const tick = () => {
        const sec = (performance.now() - t0) / 1000;
        if (onProgress) onProgress(Math.min(1, sec / seconds));
        if (sec >= seconds || v.ended) resolve();
        else setTimeout(tick, 100);
      };
      tick();
    });
    running = false;
    v.pause();
    rec.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(chunks, { type: 'video/mp4' });
    return blob.size > 1000 ? blob : null;
  }

  // Choisir une image dans une vidéo avec un curseur (vignette du projet, ou d'une vidéo du carrousel)
  function pfPicker(root, w, h) {
    const canvas = $('canvas', root);
    const range = $('input[type="range"]', root);
    const img = $('img', root);
    if (img) pfImgFallback(img);
    const empty = $('[data-pick-empty]', root);
    let v = null;
    let src = null;
    let t = 0;
    let dirty = false;
    let token = 0;
    let busy = false;
    let again = false;
    const paint = () => { if (v) { pfDraw(v, v.videoWidth, v.videoHeight, w, h, canvas); canvas.hidden = false; if (img) img.hidden = true; if (empty) empty.hidden = true; } };
    async function ensure() {
      if (v || !src) return v;
      const my = ++token;
      const vv = await pfLoadVideo(src);
      if (my !== token) { vv.remove(); return null; }
      v = vv;
      t = (v.duration || 0) * (Number(range.value) / 1000);
      return v;
    }
    async function show() {
      if (busy) { again = true; return; }
      busy = true;
      try {
        do {
          again = false;
          if (!(await ensure())) return;
          t = (v.duration || 0) * (Number(range.value) / 1000);
          await pfSeek(v, t);
          paint();
        } while (again);
      } catch (e) { toast(fr(e)); } finally { busy = false; }
    }
    range.addEventListener('input', () => { dirty = true; show(); root.dispatchEvent(new CustomEvent('pick')); });
    return {
      // Nouvelle source : url d'une vidéo (fichier choisi ou vidéo du site), ou null. keep : garder l'image actuelle affichée
      async set(url, { keep = false, imgSrc = '' } = {}) {
        token += 1;
        if (v) { v.remove(); v = null; }
        src = url;
        dirty = !keep && !!url;
        range.disabled = !url;
        if (img) { img.hidden = !imgSrc; if (imgSrc) img.src = imgSrc; }
        canvas.hidden = true;
        if (empty) empty.hidden = !!(imgSrc || url);
        if (url && !keep) await show();
      },
      async capture(cw, ch) {
        if (!(await ensure())) throw new Error('Vidéo indisponible pour la vignette.');
        return pfFrame(v, t, cw, ch);
      },
      async preview(onProgress) {
        if (!(await ensure())) return null;
        return pfPreview(v, t, onProgress);
      },
      get dirty() { return dirty; },
      get playable() { return !!src; },
      destroy() { token += 1; if (v) v.remove(); v = null; },
    };
  }

  async function startPortfolio(api) {
    show('portfolio');
    document.title = 'Portfolio du site · BORDZZ';
    const listEl = $('[data-pf-list]');
    const stateEl = $('[data-pf-state]');
    const pubBtn = $('[data-pf-publish]');
    const discardBtn = $('[data-pf-discard]');
    let live = null;
    let draft = [];

    const strip = (p) => {
      const out = { title: p.title, category: p.category, year: p.year, cover: p.cover, preview: p.preview ?? null,
        about: p.about || '', about_en: p.about_en || '',
        videos: (p.videos || []).map((v) => ({ title: v.title || '', src: v.src, poster: v.poster ?? null })) };
      if (p.photos && p.photos.length) out.photos = p.photos.map((ph) => ({ src: ph.src, w: ph.w, h: ph.h }));
      return p.id ? { id: p.id, ...out } : out;
    };
    const sig = (list) => JSON.stringify(list.map(strip));
    const dirtyAll = () => live && sig(draft) !== sig(live.projects);
    function saveDraft() {
      try {
        if (!dirtyAll()) localStorage.removeItem(PF_DRAFT);
        else localStorage.setItem(PF_DRAFT, JSON.stringify({ base: live.base, projects: draft }));
      } catch (e) { toast('Le brouillon n\'a pas pu être gardé dans ce navigateur : publiez avant de fermer la page.'); }
    }

    async function load(note, thumbs) {
      stateEl.textContent = 'Chargement du portfolio…';
      pubBtn.disabled = true;
      try {
        live = await api.list();
      } catch (e) {
        stateEl.textContent = fr(e);
        return;
      }
      draft = JSON.parse(JSON.stringify(live.projects));
      draft.forEach((p) => { p._key = p.id || uid(); });
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem(PF_DRAFT) || 'null'); } catch (e) { /* rien */ }
      if (saved && saved.base === live.base && Array.isArray(saved.projects)) {
        draft = saved.projects;
        if (dirtyAll()) toast('Vos changements non publiés ont été retrouvés.', true);
      } else if (saved) {
        localStorage.removeItem(PF_DRAFT);
        toast('Le portfolio a changé depuis votre brouillon : le brouillon a été mis de côté.');
      }
      // Miniatures fabriquées avant la publication (la liste garde le même ordre)
      if (thumbs) {
        draft.forEach((p, i) => {
          const t = thumbs[i];
          if (!t || t.title !== p.title) return;
          if (t.cover) p._thumb = t.cover;
          (p.videos || []).forEach((v, j) => { if (t.videos[j]) v._thumb = t.videos[j]; });
          (p.photos || []).forEach((ph, j) => { if (t.photos && t.photos[j]) ph._thumb = t.photos[j]; });
        });
        live.projects = JSON.parse(JSON.stringify(draft));
      }
      render();
      if (note) { stateEl.textContent = note; }
    }

    function render() {
      const liveSig = new Map(live.projects.map((p) => [p.id, JSON.stringify(strip(p))]));
      listEl.replaceChildren(...draft.map((p, i) => row(p, i, liveSig)));
      const changed = dirtyAll();
      const gone = live.projects.filter((p) => !draft.some((d) => d.id === p.id));
      stateEl.textContent = changed
        ? `Changements non publiés${gone.length ? ` · ${plural(gone.length, 'projet retiré', 'projets retirés')}` : ''} · ${plural(draft.length, 'projet', 'projets')} après publication`
        : `${plural(draft.length, 'projet', 'projets')} en ligne · tout est publié`;
      stateEl.classList.toggle('is-dirty', !!changed);
      pubBtn.disabled = !changed;
      discardBtn.hidden = !changed;
    }

    function row(p, i, liveSig) {
      const li = el('li', 'pfr');
      const img = el('img', 'pfr__img');
      img.alt = '';
      img.loading = 'lazy';
      pfImgFallback(img);
      img.src = p._thumb || (pfIsPath(p.cover) ? `../${p.cover}` : '');
      const t = el('span', 'pfr__t');
      const nv = (p.videos || []).length;
      const np = (p.photos || []).length;
      t.append(el('b', '', p.title), el('small', '', `${PF_CATS[p.category] || p.category} · ${p.year}${nv > 1 ? ` · carrousel de ${nv} vidéos` : ''}${!nv ? ' · 100 % photo' : ''}${np ? ` · ${plural(np, 'photo', 'photos')}` : ''}${nv && !p.preview ? ' · sans aperçu animé' : ''}`));
      const tag = !p.id || !liveSig.has(p.id) ? 'Nouveau' : liveSig.get(p.id) !== JSON.stringify(strip(p)) ? 'Modifié' : '';
      if (tag) t.append(el('em', 'pfr__tag', tag));
      const acts = el('span', 'pfr__acts');
      const btn = (label, aria, fn, disabled) => {
        const b = el('button', 'ctl', label);
        b.type = 'button';
        b.setAttribute('aria-label', aria);
        b.title = aria;
        b.disabled = !!disabled;
        b.addEventListener('click', fn);
        return b;
      };
      const move = (d) => { const [x] = draft.splice(i, 1); draft.splice(i + d, 0, x); saveDraft(); render(); };
      acts.append(
        btn('↑', 'Monter', () => move(-1), i === 0),
        btn('↓', 'Descendre', () => move(1), i === draft.length - 1),
        btn('Modifier', `Modifier « ${p.title} »`, () => openEditor(i)),
        btn('Retirer', `Retirer « ${p.title} » du site`, () => {
          if (!window.confirm(`Retirer « ${p.title} » du site ? Ses vidéos seront supprimées à la publication.`)) return;
          draft.splice(i, 1);
          saveDraft();
          render();
        }),
      );
      li.append(el('span', 'pfr__n', String(i + 1).padStart(3, '0')), img, t, acts);
      return li;
    }

    pubBtn.addEventListener('click', async () => {
      if (!window.confirm('Publier ces changements sur bordzz.fr ? Le site sera à jour dans une minute environ.')) return;
      pubBtn.disabled = true;
      pubBtn.textContent = 'Publication…';
      try {
        const thumbs = draft.map((p) => ({ title: p.title, cover: p._thumb, videos: (p.videos || []).map((v) => v._thumb), photos: (p.photos || []).map((ph) => ph._thumb) }));
        const r = await api.save(live.base, draft.map(strip));
        localStorage.removeItem(PF_DRAFT);
        toast(r.commit ? 'Publié : le site est à jour dans une minute environ.' : 'Rien à publier.', true);
        await load(r.commit ? 'Publié · le site est à jour dans une minute environ (rechargez la page d\'accueil).' : '', thumbs);
      } catch (e) {
        toast(fr(e));
        pubBtn.disabled = false;
      } finally {
        pubBtn.textContent = 'Publier sur le site';
      }
    });
    discardBtn.addEventListener('click', () => {
      if (!window.confirm('Annuler tous les changements non publiés ?')) return;
      draft = JSON.parse(JSON.stringify(live.projects));
      saveDraft();
      render();
    });
    $('[data-pf-add]').addEventListener('click', () => openEditor(-1));
    // Le brouillon est gardé dans le navigateur : on ne prévient avant de quitter que pendant un envoi
    window.addEventListener('beforeunload', (e) => { if (working) { e.preventDefault(); e.returnValue = ''; } });

    /* ----- La fenêtre d'édition ----- */
    const dlg = $('[data-pfe]');
    const nameIn = $('[data-pfe-name]');
    const catIn = $('[data-pfe-cat]');
    const yearIn = $('[data-pfe-year]');
    const aboutIn = $('[data-pfe-about]');
    const aboutEnIn = $('[data-pfe-about-en]');
    const vidList = $('[data-pfe-videos]');
    const errEl = $('[data-pfe-err]');
    const okBtn = $('[data-pfe-ok]');
    const upBox = $('[data-pfe-up]');
    const upFill = $('[data-pfe-fill]');
    const upState = $('[data-pfe-state]');
    const pickRoot = $('[data-pfe-pick]');
    const cover = pfPicker(pickRoot, 480, 270);
    const coverFileWrap = $('[data-pick-filewrap]');
    const coverFileIn = $('[data-pick-file]');
    const pickHint = $('[data-pick-hint]');
    const photoList = $('[data-pfe-photos]');
    const photoIn = $('[data-pfe-photo-file]');
    const photoDrop = $('[data-pfe-photo-drop]');
    let ed = null;
    let editing = -1;
    let working = false;
    const urls = [];
    const objUrl = (f) => { const u = URL.createObjectURL(f); urls.push(u); return u; };

    // La source jouable d'une vidéo de l'éditeur (fichier choisi, ou vidéo déjà sur le site)
    const playSrc = (v) => (v.file ? (v.url || (v.url = objUrl(v.file))) : (!v.link && pfIsPath(v.src) ? `../${v.src}` : null));

    // La photo choisie pour la vignette (projet sans vidéo) : son image, pour l'aperçu
    const photoSrc = (ph) => (ph.file ? (ph.url || (ph.url = objUrl(ph.file))) : ph._thumb || (pfIsPath(ph.src) ? `../${ph.src}` : ''));
    function refreshCover(firstChanged) {
      const v0 = ed.videos[0];
      if (!v0) {
        // 100 % photo : la vignette est l'une des photos (la première, sauf choix)
        coverFileWrap.hidden = true;
        $('[data-pick-range]').hidden = true;
        pickHint.hidden = false;
        pickHint.textContent = ed.photos.length
          ? 'Projet 100 % photo : la vignette est la photo marquée en rouge. Pour en changer, cliquez « Vignette » sous une autre photo.'
          : 'Projet 100 % photo : ajoutez les photos, la première sert de vignette.';
        const ph = ed.coverPhoto != null ? ed.photos[ed.coverPhoto] : null;
        const keep = ed.coverPhoto == null && !!ed.cover && (pfIsPath(ed.cover) || !!ed._thumb) && !ed.coverFromVideo;
        const shown = ph ? photoSrc(ph) : keep ? (ed._thumb || `../${ed.cover}`) : (ed.photos[0] ? photoSrc(ed.photos[0]) : '');
        cover.set(null, { imgSrc: shown });
        return;
      }
      pickHint.textContent = 'Faites glisser pour choisir l\'image de la vignette : l\'aperçu animé de 6 secondes démarre au même endroit.';
      const isLink = !!(v0 && (v0.link || (!v0.file && PF_LINK.test(v0.src || ''))));
      coverFileWrap.hidden = !isLink;
      pickHint.hidden = isLink;
      $('[data-pick-range]').hidden = isLink;
      if (isLink) {
        cover.set(null, { imgSrc: ed.coverFile ? objUrl(ed.coverFile) : (pfIsPath(ed.cover) ? `../${ed.cover}` : '') });
        return;
      }
      const src = v0 ? playSrc(v0) : null;
      const keep = !firstChanged && !!ed.cover && (pfIsPath(ed.cover) || !!ed._thumb);
      cover.set(src, { keep, imgSrc: keep ? (ed._thumb || `../${ed.cover}`) : '' });
    }

    function videoRow(v, j) {
      const multi = ed.videos.length > 1;
      const li = el('li', 'pfv__item');
      const head = el('div', 'pfv__head');
      head.append(el('b', '', j === 0 ? (multi ? 'Vidéo 1 · s\'ouvre en premier' : 'La vidéo') : `Vidéo ${j + 1}`));
      const tools = el('span', 'pfv__tools');
      const tool = (label, aria, fn, disabled) => {
        const b = el('button', 'link', label);
        b.type = 'button';
        b.setAttribute('aria-label', aria);
        b.disabled = !!disabled;
        b.addEventListener('click', fn);
        return b;
      };
      if (!multi) {
        tools.append(tool('Retirer', 'Retirer la vidéo (projet 100 % photo)', () => { ed.videos.splice(j, 1); renderVideos(true); }));
      } else {
        const mv = (d) => {
          const [x] = ed.videos.splice(j, 1);
          ed.videos.splice(j + d, 0, x);
          renderVideos(j === 0 || j + d === 0);
        };
        tools.append(
          tool('↑', 'Monter cette vidéo', () => mv(-1), j === 0),
          tool('↓', 'Descendre cette vidéo', () => mv(1), j === ed.videos.length - 1),
          tool('Retirer', 'Retirer cette vidéo', () => { ed.videos.splice(j, 1); renderVideos(j === 0); }),
        );
      }
      head.append(tools);
      li.append(head);

      if (multi) {
        const lab = el('label', 'field field--paper');
        lab.append(el('span', '', 'Titre dans le carrousel'));
        const inp = el('input');
        inp.type = 'text';
        inp.maxLength = 80;
        inp.value = v.title || '';
        inp.placeholder = j === 0 ? 'Aftermovie' : 'Teaser, Making-of…';
        inp.addEventListener('input', () => { v.title = inp.value; });
        lab.append(inp);
        li.append(lab);
      }

      const cur = el('p', 'pfv__cur');
      const describe = () => {
        if (v.file) cur.textContent = `Nouveau fichier : ${v.file.name} · ${pfSize(v.file.size)}`;
        else if (v.link) cur.textContent = `Lien : ${v.link}`;
        else if (PF_LINK.test(v.src || '')) cur.textContent = `Lien : ${v.src}`;
        else if (pfIsPath(v.src)) cur.textContent = `Sur le site : ${v.src.split('/').pop()}`;
        else cur.textContent = 'Pas encore de vidéo.';
      };
      describe();
      li.append(cur);

      const drop = el('label', 'drop drop--sm');
      const fin = el('input', 'drop__input');
      fin.type = 'file';
      fin.accept = 'video/mp4,.mp4';
      drop.append(fin, el('span', 'drop__main', v.src || v.file ? 'Remplacer par un fichier MP4' : 'Glissez la vidéo MP4, ou cliquez'), el('span', 'drop__sub', '25 Mo au plus, comme aujourd\'hui'));
      ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.add('is-over')));
      ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('is-over')));
      fin.addEventListener('change', () => {
        const f = fin.files && fin.files[0];
        if (!f) return;
        if (!/\.mp4$/i.test(f.name) && f.type !== 'video/mp4') { errEl.textContent = 'Il faut un fichier MP4 (H.264).'; fin.value = ''; return; }
        if (f.size > PF_MAX) { errEl.textContent = `Ce fichier fait ${pfSize(f.size)} : 25 Mo au plus. Plus lourd, mettez-le sur YouTube ou Vimeo et collez le lien.`; fin.value = ''; return; }
        errEl.textContent = '';
        v.file = f;
        v.url = null;
        v.link = '';
        v.posterDirty = true;
        describe();
        if (j === 0) refreshCover(true);
        if (mini) mini.set(playSrc(v));
      });
      li.append(drop);

      const det = el('details', 'manual');
      det.append(el('summary', '', 'ou un lien YouTube / Vimeo'));
      const linkIn = el('input');
      linkIn.type = 'url';
      linkIn.placeholder = 'https://youtu.be/…';
      linkIn.value = v.link || (PF_LINK.test(v.src || '') ? v.src : '');
      if (linkIn.value) det.open = true;
      linkIn.addEventListener('change', () => {
        const val = linkIn.value.trim();
        if (val && !PF_LINK.test(val)) { errEl.textContent = 'Seuls les liens YouTube et Vimeo sont acceptés.'; return; }
        errEl.textContent = '';
        v.link = val;
        if (val) { v.file = null; v.url = null; }
        describe();
        if (j === 0) refreshCover(true);
      });
      const linkLab = el('label', 'field field--paper');
      linkLab.append(el('span', '', 'Lien de la vidéo'), linkIn);
      det.append(linkLab);
      li.append(det);

      // Carrousel : chaque vidéo a sa propre vignette
      let mini = null;
      if (multi) {
        const box = el('div', 'pick pick--mini');
        const stage = el('div', 'pick__stage');
        const im = el('img');
        im.alt = '';
        const cv = el('canvas');
        cv.width = 192;
        cv.height = 108;
        cv.hidden = true;
        const em = el('span', 'pick__empty', 'Vignette prise dans la vidéo');
        em.dataset.pickEmpty = '';
        stage.append(im, cv, em);
        const rg = el('input');
        rg.type = 'range';
        rg.min = '0';
        rg.max = '1000';
        rg.value = '300';
        rg.setAttribute('aria-label', `Choisir l'image de la vidéo ${j + 1}`);
        box.append(stage, rg, el('span', 'pick__hint', 'Image de cette vidéo dans le carrousel'));
        li.append(box);
        mini = pfPicker(box, 192, 108);
        v.mini = mini;
        const posterSrc = v.posterThumb || (pfIsPath(v.poster) ? `../${v.poster}` : '');
        mini.set(playSrc(v), { keep: !!posterSrc && !v.file, imgSrc: posterSrc });
      } else {
        v.mini = null;
      }
      return li;
    }

    function renderVideos(firstChanged) {
      ed.videos.forEach((v) => { if (v.mini) v.mini.destroy(); });
      vidList.replaceChildren(...(ed.videos.length ? ed.videos.map(videoRow) : [el('li', 'pfv__item', 'Aucune vidéo : projet 100 % photo.')]));
      if (ed.photos) renderPhotos();
      $('[data-pfe-addvid]').textContent = !ed.videos.length ? '+ Ajouter une vidéo' : ed.videos.length > 1 ? '+ Ajouter une vidéo au carrousel' : '+ Ajouter une 2e vidéo (carrousel)';
      if (firstChanged) refreshCover(true);
    }

    function openEditor(index) {
      editing = index;
      const p = index >= 0 ? draft[index] : null;
      ed = p
        ? { id: p.id, _key: p._key, title: p.title, category: p.category, year: p.year, cover: p.cover, preview: p.preview, _thumb: p._thumb,
          about: p.about || '', about_en: p.about_en || '',
          videos: (p.videos || []).map((v) => ({ title: v.title, src: v.src, poster: v.poster, posterThumb: v._thumb, file: null, link: '' })),
          photos: (p.photos || []).map((ph) => ({ src: ph.src, w: ph.w, h: ph.h, _thumb: ph._thumb, file: null })) }
        : { _key: uid(), title: '', category: 'aftermovie', year: String(new Date().getFullYear()), cover: null, preview: null, videos: [{ title: '', src: null, poster: null, file: null, link: '' }], photos: [] };
      ed.coverPhoto = null;
      ed.coverFromVideo = !!(p && (p.videos || []).length);
      photoIn.value = '';
      renderPhotos();
      $('[data-pfe-title]').textContent = p ? `Modifier « ${p.title} »` : 'Nouveau projet';
      nameIn.value = ed.title;
      catIn.value = ed.category;
      yearIn.value = ed.year;
      aboutIn.value = ed.about || '';
      aboutEnIn.value = ed.about_en || '';
      ed.coverFile = null;
      coverFileIn.value = '';
      errEl.textContent = '';
      upBox.hidden = true;
      okBtn.disabled = false;
      renderVideos(false);
      refreshCover(false);
      dlg.showModal();
      if (!p) nameIn.focus();
    }
    $('[data-pfe-addvid]').addEventListener('click', () => {
      if (ed.videos.length >= 20) return;
      const wasEmpty = !ed.videos.length;
      ed.videos.push({ title: '', src: null, poster: null, file: null, link: '' });
      renderVideos(wasEmpty);
    });
    coverFileIn.addEventListener('change', () => {
      const f = coverFileIn.files && coverFileIn.files[0];
      ed.coverFile = f || null;
      refreshCover(false);
    });

    /* Les photos du projet */
    function renderPhotos() {
      $('[data-pfe-photo-count]').textContent = ed.photos.length ? `· ${ed.photos.length} / ${PF_MAX_PHOTOS}` : '';
      const coverAt = !ed.videos.length ? (ed.coverPhoto != null ? ed.coverPhoto : (ed.cover && !ed.coverFromVideo ? -1 : 0)) : -1;
      photoList.replaceChildren(...ed.photos.map((ph, k) => {
        const li = el('li', `pfp__item${k === coverAt ? ' is-cover' : ''}`);
        const im = el('img', 'pfp__img');
        im.alt = '';
        im.loading = 'lazy';
        pfImgFallback(im);
        im.src = photoSrc(ph);
        li.append(im, el('span', 'pfp__n', String(k + 1).padStart(2, '0')));
        if (ph.file) li.append(el('span', 'pfp__new', 'Nouvelle'));
        const tools = el('span', 'pfp__tools');
        const tool = (label, aria, fn, disabled) => {
          const b = el('button', 'link', label);
          b.type = 'button';
          b.setAttribute('aria-label', aria);
          b.title = aria;
          b.disabled = !!disabled;
          b.addEventListener('click', fn);
          return b;
        };
        const mv = (d) => {
          const [x] = ed.photos.splice(k, 1);
          ed.photos.splice(k + d, 0, x);
          if (ed.coverPhoto === k) ed.coverPhoto = k + d;
          else if (ed.coverPhoto === k + d) ed.coverPhoto = k;
          renderPhotos();
        };
        tools.append(
          tool('←', `Avancer la photo ${k + 1}`, () => mv(-1), k === 0),
          tool('→', `Reculer la photo ${k + 1}`, () => mv(1), k === ed.photos.length - 1),
        );
        if (!ed.videos.length) tools.append(tool('Vignette', `Prendre la photo ${k + 1} comme vignette du projet`, () => { ed.coverPhoto = k; renderPhotos(); }, k === coverAt));
        tools.append(tool('✕', `Retirer la photo ${k + 1}`, () => {
          ed.photos.splice(k, 1);
          if (ed.coverPhoto === k) ed.coverPhoto = null;
          else if (ed.coverPhoto != null && ed.coverPhoto > k) ed.coverPhoto -= 1;
          renderPhotos();
        }));
        li.append(tools);
        return li;
      }));
      if (!ed.videos.length) refreshCover(false);
    }
    async function addPhotos(files) {
      const list = [...files].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name));
      if (!list.length) return;
      const room = PF_MAX_PHOTOS - ed.photos.length;
      if (list.length > room) toast(`${PF_MAX_PHOTOS} photos au plus : ${list.length - Math.max(0, room)} n'ont pas été ajoutées.`);
      const seen = new Set(ed.photos.filter((ph) => ph.file).map((ph) => `${ph.file.name}|${ph.file.size}`));
      list.slice(0, Math.max(0, room)).forEach((f) => {
        if (seen.has(`${f.name}|${f.size}`)) return;
        seen.add(`${f.name}|${f.size}`);
        ed.photos.push({ src: null, w: 0, h: 0, file: f });
      });
      errEl.textContent = '';
      renderPhotos();
    }
    photoIn.addEventListener('change', () => { addPhotos(photoIn.files || []); photoIn.value = ''; });
    ['dragenter', 'dragover'].forEach((ev) => photoDrop.addEventListener(ev, () => photoDrop.classList.add('is-over')));
    ['dragleave', 'drop'].forEach((ev) => photoDrop.addEventListener(ev, () => photoDrop.classList.remove('is-over')));

    function closeEditor() {
      cover.destroy();
      if (ed) ed.videos.forEach((v) => { if (v.mini) v.mini.destroy(); });
      urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    }
    dlg.addEventListener('close', closeEditor);
    dlg.addEventListener('cancel', (e) => { if (working) e.preventDefault(); });
    $('[data-pfe-cancel]').addEventListener('click', (e) => { if (working) e.preventDefault(); });

    const progress = (text, frac) => {
      upBox.hidden = false;
      upState.textContent = text;
      upFill.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
    };
    const thumbOf = (canvas) => pfDraw(canvas, canvas.width, canvas.height, 320, 180).toDataURL('image/jpeg', 0.72);

    okBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      if (working) return;
      errEl.textContent = '';
      ed.title = nameIn.value.trim().replace(/\s+/g, ' ');
      ed.category = catIn.value;
      ed.year = yearIn.value.trim();
      ed.about = aboutIn.value.trim().replace(/\s+/g, ' ');
      ed.about_en = aboutEnIn.value.trim().replace(/\s+/g, ' ');
      const multi = ed.videos.length > 1;
      const bad = (m) => { errEl.textContent = m; };
      if (!ed.title) return bad('Il faut un titre.');
      if (!/^(19|20)\d{2}$/.test(ed.year)) return bad('L\'année doit s\'écrire sur 4 chiffres, ex. 2027.');
      if (!ed.videos.length && !ed.photos.length) return bad('Il faut au moins une vidéo ou une photo.');
      for (let j = 0; j < ed.videos.length; j += 1) {
        const v = ed.videos[j];
        if (!v.file && !v.link && !v.src) return bad(multi ? `Il manque la vidéo ${j + 1}.` : 'Il manque la vidéo.');
        if (multi && !String(v.title || '').trim()) return bad(`Donnez un titre à la vidéo ${j + 1} : il s'affiche dans le carrousel.`);
      }
      const v0 = ed.videos[0] || null;
      const v0Link = v0 ? v0.link || (!v0.file && PF_LINK.test(v0.src || '') ? v0.src : '') : '';
      // 100 % photo : la vignette vient de la photo choisie (sinon de la première, si la vignette actuelle n'est pas une photo)
      const coverPh = v0 ? null : ed.coverPhoto != null ? ed.photos[ed.coverPhoto] : (!ed.cover || ed.coverFromVideo ? ed.photos[0] : null);
      // Nouvelle vignette (et nouvel aperçu) : projet sans vignette, image choisie, ou nouvelle première vidéo
      const coverNeeded = v0 ? !ed.cover || (!v0Link && (cover.dirty || !!v0.file)) || (!!v0Link && !!ed.coverFile) : !!coverPh;
      if (v0 && v0Link && !ed.coverFile && !ed.cover) return bad('La première vidéo est un lien : choisissez une image pour la vignette.');
      if (v0 && !v0Link && coverNeeded && !cover.playable) return bad('Pour fabriquer la vignette, choisissez de nouveau le fichier de la première vidéo.');

      working = true;
      okBtn.disabled = true;
      dlg.classList.add('is-working');
      try {
        const out = { id: ed.id, _key: ed._key, title: ed.title, category: ed.category, year: ed.year, cover: ed.cover, preview: ed.preview, _thumb: ed._thumb,
          about: ed.about, about_en: ed.about_en, videos: [] };
        // 1. Les vidéos
        for (let j = 0; j < ed.videos.length; j += 1) {
          const v = ed.videos[j];
          const item = { title: multi ? String(v.title).trim() : '', src: v.src, poster: multi ? v.poster : null };
          if (v.file) {
            const r = await api.upload(v.file, 'video', multi ? `video-${j + 1}` : 'video', (f) => progress(`Envoi de ${multi ? `la vidéo ${j + 1}` : 'la vidéo'} (${pfSize(v.file.size)})… ${Math.round(f * 100)} %`, f));
            item.src = { blob: r.blob };
          } else if (v.link) {
            item.src = v.link;
          }
          // Vignette de la vidéo dans le carrousel
          const playable = !!playSrc(v);
          if (multi && playable && (v.file || (v.mini && v.mini.dirty) || !v.poster)) {
            progress(`Vignette de la vidéo ${j + 1}…`, 0.5);
            const c = await v.mini.capture(960, 540);
            const r = await api.upload(await pfJpeg(c), 'image', `poster-${j + 1}`, () => {});
            item.poster = { blob: r.blob };
            item._thumb = thumbOf(c);
          } else if (multi && !playable) {
            item.poster = v.poster && !v.link ? v.poster : null;
          } else if (multi) {
            item._thumb = v.posterThumb;
          }
          out.videos.push(item);
        }
        // 1 bis. Les photos (les nouvelles sont redimensionnées ici, puis envoyées une par une)
        const nPh = ed.photos.length;
        const outPhotos = [];
        for (let k = 0; k < nPh; k += 1) {
          const ph = ed.photos[k];
          if (ph.file) {
            progress(`Photo ${k + 1} sur ${nPh} : préparation…`, k / nPh);
            const prep = await pfPhoto(ph.file);
            ph._prep = prep;
            const r = await api.upload(prep.blob, 'photo', `photo-${k + 1}`, (f) => progress(`Envoi de la photo ${k + 1} sur ${nPh} (${pfSize(prep.blob.size)})… ${Math.round(f * 100)} %`, (k + f) / nPh));
            outPhotos.push({ src: { blob: r.blob }, w: prep.w, h: prep.h, _thumb: prep.thumb });
          } else {
            outPhotos.push({ src: ph.src, w: ph.w, h: ph.h, _thumb: ph._thumb });
          }
        }
        if (outPhotos.length) out.photos = outPhotos;
        // 2. La vignette du projet et l'aperçu animé
        if (coverNeeded && coverPh) {
          progress('Vignette prise dans la photo…', 0.5);
          let c;
          if (coverPh._prep) c = pfDraw(coverPh._prep.canvas, coverPh._prep.canvas.width, coverPh._prep.canvas.height, 1280, 720);
          else {
            let res = await fetch(`../${coverPh.src}`).catch(() => null);
            if (!res || !res.ok) res = await fetch(pfRaw(`/${coverPh.src}`));
            if (!res.ok) throw new Error('Photo de la vignette introuvable : réessayez dans une minute.');
            c = await pfImageFile(await res.blob(), 1280, 720);
          }
          const r = await api.upload(await pfJpeg(c), 'image', 'cover', () => {});
          out.cover = { blob: r.blob };
          out._thumb = thumbOf(c);
          out.preview = null;
        } else if (!v0) {
          out.preview = null;
        } else if (coverNeeded) {
          let c;
          if (v0Link) {
            progress('Préparation de la vignette…', 0.3);
            c = await pfImageFile(ed.coverFile, 1280, 720);
          } else {
            progress('Prise de la vignette…', 0.3);
            c = await cover.capture(1280, 720);
          }
          const r = await api.upload(await pfJpeg(c), 'image', 'cover', () => {});
          out.cover = { blob: r.blob };
          out._thumb = thumbOf(c);
          out.preview = null;
          if (!v0Link) {
            const prev = await cover.preview((f) => progress(`Fabrication de l'aperçu animé (6 s)… ${Math.round(f * 100)} %`, f));
            if (prev) {
              const rp = await api.upload(prev, 'preview', 'preview', (f) => progress(`Envoi de l'aperçu… ${Math.round(f * 100)} %`, f));
              out.preview = { blob: rp.blob };
            } else {
              toast('Ce navigateur ne sait pas fabriquer l\'aperçu animé : la vignette fixe sera utilisée (Chrome ou Safari le font).');
            }
          }
        } else if (v0Link) {
          out.preview = null;
        }
        if (editing >= 0) draft[editing] = out;
        else draft.unshift(out);
        saveDraft();
        render();
        working = false;
        dlg.close('ok');
        toast(editing >= 0 ? 'Projet modifié : pensez à publier.' : 'Projet ajouté en tête de liste : pensez à publier.', true);
      } catch (err) {
        errEl.textContent = fr(err);
        upState.textContent = 'Interrompu.';
      } finally {
        working = false;
        okBtn.disabled = false;
        dlg.classList.remove('is-working');
      }
    });

    await load();
  }

  /* ======================================================================
     STATISTIQUES DU SITE (équipe) : les chiffres de GoatCounter, lus par la
     base (fonction site_stats) avec la clé rangée dans le coffre
     ====================================================================== */
  function stLive(sb) {
    return {
      async load(days) {
        const { data, error } = await sb.rpc('site_stats', { p_days: days });
        if (error) throw new Error(fr(error));
        return data;
      },
    };
  }

  // Essai sur l'ordinateur (127.0.0.1, ?stats&mock) : des chiffres inventés, au format de GoatCounter
  function stMock() {
    return {
      async load(days) {
        await pfWait(300);
        const today = new Date();
        const seq = Array.from({ length: days }, (_, i) => {
          const d = new Date(today.getTime() - (days - 1 - i) * 86400000);
          const base = 18 + Math.round(10 * Math.sin(i / 4)) + (d.getDay() % 6 === 0 ? 14 : 0);
          return { day: d.toISOString().slice(0, 10), daily: Math.max(0, base + ((i * 7) % 9)) };
        });
        const total = seq.reduce((a, x) => a + x.daily, 0);
        const ev = (path, title, count) => ({ path, title, event: true, count, stats: [] });
        const k = days / 30;
        return {
          days,
          hits: { more: false, hits: [
            { path: '/', title: 'BORDZZ', event: false, count: total, stats: seq },
            ev('video-les-ardentes-aftermovie', 'Vidéo ouverte : Les Ardentes // Aftermovie', Math.round(64 * k)),
            ev('video-les-ardentes-aftermovie-vu-25', 'Vidéo vue à 25 % : Les Ardentes // Aftermovie', Math.round(51 * k)),
            ev('video-les-ardentes-aftermovie-vu-50', 'Vidéo vue à 50 % : Les Ardentes // Aftermovie', Math.round(38 * k)),
            ev('video-les-ardentes-aftermovie-vu-75', 'Vidéo vue à 75 % : Les Ardentes // Aftermovie', Math.round(27 * k)),
            ev('video-les-ardentes-aftermovie-vu-fin', 'Vidéo vue jusqu\'au bout : Les Ardentes // Aftermovie', Math.round(19 * k)),
            ev('video-pagaille-aftermovie', 'Vidéo ouverte : Pagaille // Aftermovie', Math.round(41 * k)),
            ev('video-pagaille-aftermovie-vu-25', 'Vidéo vue à 25 % : Pagaille // Aftermovie', Math.round(22 * k)),
            ev('video-pagaille-aftermovie-vu-50', 'Vidéo vue à 50 % : Pagaille // Aftermovie', Math.round(12 * k)),
            ev('video-the-weeknd-concert', 'Vidéo ouverte : The Weeknd // Concert', Math.round(88 * k)),
            ev('video-the-weeknd-concert-aftermovie-vu-25', 'Vidéo vue à 25 % : The Weeknd // Concert · Aftermovie', Math.round(70 * k)),
            ev('video-the-weeknd-concert-aftermovie-vu-fin', 'Vidéo vue jusqu\'au bout : The Weeknd // Concert · Aftermovie', Math.round(31 * k)),
            ev('video-the-weeknd-concert-plan-47-vu-25', 'Vidéo vue à 25 % : The Weeknd // Concert · Plan 47', Math.round(16 * k)),
            ev('partage-les-ardentes-aftermovie', 'Lien à un moment copié : Les Ardentes // Aftermovie', Math.round(3 * k)),
            ev('contact-mail', 'Contact : clic sur l\'adresse mail', Math.round(9 * k)),
            ev('contact-copie', 'Contact : adresse mail copiée', Math.round(5 * k)),
            ev('contact-instagram', 'Contact : clic vers Instagram', Math.round(14 * k)),
            ev('brief-ouvert', 'Brief ouvert', 4),
          ] },
          refs: { more: false, stats: [
            { name: '', count: Math.round(total * 0.42) }, { name: 'Instagram', count: Math.round(total * 0.31) },
            { name: 'Google', count: Math.round(total * 0.17) }, { name: 'linktr.ee', count: Math.round(total * 0.06) }, { name: 'facebook.com', count: 4 },
          ] },
          sizes: { more: false, stats: [
            { id: 'phone', name: '', count: Math.round(total * 0.66) }, { id: 'tablet', name: '', count: Math.round(total * 0.07) },
            { id: 'desktop', name: '', count: Math.round(total * 0.19) }, { id: 'desktophd', name: '', count: Math.round(total * 0.08) }, { id: 'unknown', name: '', count: 0 },
          ] },
        };
      },
    };
  }

  // GoatCounter range les écrans par largeur, dans le champ « id » : phone (600 px ou moins),
  // tablet (jusqu'à 1000 px), desktop (jusqu'à 1920 px), desktophd (au-delà), unknown
  const ST_SIZES = { phone: 'Téléphone', tablet: 'Tablette ou grand téléphone', desktop: 'Ordinateur', desktophd: 'Grand écran', unknown: 'Inconnu' };
  const stNum = (n) => Number(n || 0).toLocaleString('fr-FR');
  const stPct = (a, b) => (b ? `${Math.round((a / b) * 100)} %` : '—');

  async function startStats(api) {
    show('stats');
    document.title = 'Statistiques · BORDZZ';
    const stateEl = $('[data-st-state]');
    let days = [7, 30, 365].includes(Number(localStorage.getItem('bz-stats-days'))) ? Number(localStorage.getItem('bz-stats-days')) : 30;
    let token = 0;
    $$('[data-st-days]').forEach((b) => b.addEventListener('click', () => {
      days = Number(b.dataset.stDays);
      try { localStorage.setItem('bz-stats-days', String(days)); } catch (e) { /* rien */ }
      load();
    }));

    async function load() {
      const my = ++token;
      $$('[data-st-days]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.stDays) === days)));
      stateEl.textContent = 'Chargement des chiffres…';
      try {
        const d = await api.load(days);
        if (my !== token) return;
        render(d);
        stateEl.textContent = `${days === 365 ? '12 derniers mois' : `${days} derniers jours`} · mis à jour à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
      } catch (e) {
        if (my !== token) return;
        stateEl.textContent = fr(e);
      }
    }

    function bars(target, rows, emptyText) {
      const box = $(target);
      const total = rows.reduce((a, r) => a + r.count, 0);
      const max = Math.max(1, ...rows.map((r) => r.count));
      if (!rows.length || !total) { box.replaceChildren(el('li', 'st__empty', emptyText)); return; }
      box.replaceChildren(...rows.map((r) => {
        const li = el('li', 'st__row');
        const fill = el('span', 'st__fill');
        fill.style.width = `${(r.count / max) * 100}%`;
        li.append(el('span', 'st__name', r.name), el('span', 'st__track'), el('span', 'st__val', `${stNum(r.count)} · ${stPct(r.count, total)}`));
        li.children[1].append(fill);
        return li;
      }));
    }

    function chart(seq) {
      const box = $('[data-st-chart]');
      if (!seq.length || !seq.some((x) => x.n)) { box.replaceChildren(el('p', 'st__empty', 'Pas encore de visites sur cette période.')); return; }
      const max = Math.max(...seq.map((x) => x.n));
      const W = 1000;
      const H = 220;
      const gap = seq.length > 40 ? 2 : 6;
      const bw = (W - gap * (seq.length - 1)) / seq.length;
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', `Visites : ${seq.map((x) => `${x.label} ${x.n}`).join(', ')}`);
      seq.forEach((x, i) => {
        const h = max ? Math.max(x.n ? 3 : 0, (x.n / max) * (H - 6)) : 0;
        const r = document.createElementNS(ns, 'rect');
        r.setAttribute('x', String(i * (bw + gap)));
        r.setAttribute('y', String(H - h));
        r.setAttribute('width', String(Math.max(1, bw)));
        r.setAttribute('height', String(h));
        r.setAttribute('class', x.today ? 'st__bar-now' : 'st__bar-col');
        const t = document.createElementNS(ns, 'title');
        t.textContent = `${x.label} : ${stNum(x.n)} visite${x.n > 1 ? 's' : ''}`;
        r.append(t);
        svg.append(r);
      });
      const axis = el('div', 'st__axis');
      axis.append(el('span', '', seq[0].label), el('span', '', `max ${stNum(max)} par ${seq.length > 40 || days === 365 ? 'mois' : 'jour'}`), el('span', '', seq[seq.length - 1].label));
      box.replaceChildren(svg, axis);
    }

    function render(d) {
      const hits = (d.hits && d.hits.hits) || [];
      const pages = hits.filter((h) => !h.event);
      const events = hits.filter((h) => h.event);
      const visits = pages.reduce((a, h) => a + (h.count || 0), 0);

      // Courbe : par jour (7 et 30 jours), par mois (12 mois)
      const perDay = new Map();
      pages.forEach((h) => (h.stats || []).forEach((x) => perDay.set(x.day, (perDay.get(x.day) || 0) + (x.daily || 0))));
      const today = new Date();
      const iso = (dt) => `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
      let seq = [];
      if (days === 365) {
        for (let m = 11; m >= 0; m -= 1) {
          const dt = new Date(today.getFullYear(), today.getMonth() - m, 1);
          const key = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}`;
          let n = 0;
          perDay.forEach((v, k) => { if (k.startsWith(key)) n += v; });
          seq.push({ label: dt.toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' }), n, today: m === 0 });
        }
      } else {
        for (let i = days - 1; i >= 0; i -= 1) {
          const dt = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
          seq.push({ label: dt.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }), n: perDay.get(iso(dt)) || 0, today: i === 0 });
        }
      }
      chart(seq);

      // Vidéos : ouvertures, part regardée, partages
      const vids = new Map();
      const row = (key, name) => {
        if (!vids.has(key)) vids.set(key, { key, name, open: null, 25: 0, 50: 0, 75: 0, fin: 0, share: 0 });
        const r = vids.get(key);
        if (name && (!r.name || r.name.length < name.length)) r.name = name;
        return r;
      };
      const after = (t) => String(t || '').replace(/^[^:]*:\s*/, '').trim();
      const contacts = { mail: 0, copie: 0, instagram: 0 };
      events.forEach((h) => {
        let m = h.path.match(/^video-(.+)-vu-(25|50|75|fin)$/);
        if (m) { row(m[1], after(h.title))[m[2]] += h.count; return; }
        m = h.path.match(/^video-(.+)$/);
        if (m) { const r = row(m[1], after(h.title)); r.open = (r.open || 0) + h.count; return; }
        m = h.path.match(/^partage-(.+)$/);
        if (m) { row(m[1], after(h.title)).share += h.count; return; }
        m = h.path.match(/^contact-(mail|copie|instagram)$/);
        if (m) contacts[m[1]] += h.count;
      });
      // Les projets les plus ouverts d'abord ; les vidéos d'un carrousel juste sous leur projet
      const all = [...vids.values()];
      const tops = all.filter((r) => r.open != null).sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
      const kids = all.filter((r) => r.open == null).sort((a, b) => b[25] - a[25] || a.name.localeCompare(b.name));
      const list = [];
      tops.forEach((t) => { list.push(t); kids.filter((k) => k.key.startsWith(`${t.key}-`)).forEach((k) => list.push(k)); });
      kids.forEach((k) => { if (!list.includes(k)) list.push(k); });
      const opened = list.reduce((a, r) => a + (r.open || 0), 0);
      const fin = list.reduce((a, r) => a + r.fin, 0);
      const contactsTotal = contacts.mail + contacts.copie + contacts.instagram;

      // Chiffres clés
      const kpi = (label, value, sub) => {
        const b = el('div', 'st__kpi');
        b.append(el('span', 'st__kpi-l', label), el('b', 'st__kpi-v', value), el('span', 'st__kpi-s', sub || ''));
        return b;
      };
      $('[data-st-kpis]').replaceChildren(
        kpi('Visites', stNum(visits), 'personnes venues sur le site'),
        kpi('Vidéos ouvertes', stNum(opened), visits ? `${stPct(opened, visits)} des visites` : ''),
        kpi('Vues jusqu\'au bout', stNum(fin), opened ? `${stPct(fin, opened)} des ouvertures` : ''),
        kpi('Contacts', stNum(contactsTotal), 'mail, adresse copiée, Instagram'),
      );

      // Tableau des vidéos
      const tbl = $('[data-st-videos]');
      const head = el('tr');
      ['Vidéo', 'Ouvertures', '25 %', '50 %', '75 %', 'Jusqu\'au bout', 'Partages'].forEach((t) => head.append(el('th', '', t)));
      const thead = el('thead');
      thead.append(head);
      const tbody = el('tbody');
      const cell = (n, base) => (n ? `${stNum(n)}${base ? ` (${stPct(n, base)})` : ''}` : '—');
      list.forEach((r) => {
        const tr = el('tr');
        // Vidéo d'un carrousel : on la compare aux ouvertures du projet
        const parent = r.open == null ? list.find((q) => q.open != null && r.key.startsWith(`${q.key}-`)) : null;
        const base = r.open || (parent ? parent.open : 0);
        if (parent) tr.className = 'st__sub';
        tr.append(el('th', '', r.name || '—'), el('td', '', r.open == null ? '—' : stNum(r.open)),
          el('td', '', cell(r[25], base)), el('td', '', cell(r[50], base)), el('td', '', cell(r[75], base)),
          el('td', r.fin ? 'st__fin' : '', cell(r.fin, base)), el('td', '', r.share ? stNum(r.share) : '—'));
        tbody.append(tr);
      });
      if (!list.length) {
        const tr = el('tr');
        const td = el('td', 'st__empty', 'Aucune vidéo ouverte sur cette période.');
        td.colSpan = 7;
        tr.append(td);
        tbody.append(tr);
      }
      tbl.replaceChildren(thead, tbody);

      // Sources, écrans, contacts
      const refs = ((d.refs && d.refs.stats) || []).map((r) => ({ name: r.name ? r.name.replace(/^www\./, '') : 'Direct ou inconnu', count: r.count || 0 }));
      bars('[data-st-refs]', refs, 'Pas encore de données.');
      const sizes = ((d.sizes && d.sizes.stats) || [])
        .map((r) => { const key = String(r.id || r.name || 'unknown').toLowerCase(); return { name: ST_SIZES[key] || r.name || r.id, count: r.count || 0 }; })
        .filter((r) => r.count > 0);
      bars('[data-st-sizes]', sizes, 'Pas encore de données.');
      bars('[data-st-contacts]', [
        { name: 'Clic sur l\'adresse mail', count: contacts.mail },
        { name: 'Adresse mail copiée', count: contacts.copie },
        { name: 'Clic vers Instagram', count: contacts.instagram },
      ], 'Aucun contact sur cette période.');
    }

    await load();
  }

  /* ======================================================================
     DÉMARRAGE
     ====================================================================== */
  async function whoami(sb, session) {
    const email = String(session.user.email || '').toLowerCase();
    const me = { email, name: email.split('@')[0], role: 'client', needsMfa: false };
    // La base dit si l'on fait partie de l'équipe, et si le code de l'appli d'authentification reste à valider
    const { data: st, error } = await sb.rpc('team_status');
    if (!error && st) {
      if (st.team) {
        me.role = 'team';
        if (st.name) me.name = st.name;
        me.needsMfa = !!st.mfa_required && st.aal !== 'aal2';
        me.expired = !!st.mfa_expired;
      }
      return me;
    }
    // Base pas encore à jour : ancienne vérification
    const { data } = await sb.from('team').select('email,name');
    const row = (data || []).find((t) => t.email === email);
    if (row) { me.role = 'team'; me.name = row.name; }
    return me;
  }

  /* ======================================================================
     DOUBLE AUTHENTIFICATION DE L'ÉQUIPE (code à 6 chiffres d'une appli)
     Sans ce code, la base refuse tout droit d'équipe : un mot de passe ou
     une boîte mail volés ne suffisent pas.
     ====================================================================== */
  async function startMfa(sb) {
    show('mfa');
    const form = $('[data-mfa-form]');
    const input = $('[data-mfa-code]');
    const submit = $('[data-mfa-submit]');
    let factorId = null;
    const fail = (e) => { toast(fr(e)); submit.disabled = false; };
    try {
      const { data: list, error } = await sb.auth.mfa.listFactors();
      if (error) throw error;
      const verified = (list.totp || []).find((f) => f.status === 'verified');
      if (verified) {
        factorId = verified.id;
        $('[data-mfa-lead]').textContent = 'Entrez le code à 6 chiffres affiché par votre appli d\'authentification.';
      } else {
        // Première fois : on efface les essais d'inscription inachevés, puis on crée le code
        for (const f of (list.all || []).filter((x) => x.factor_type === 'totp' && x.status !== 'verified')) {
          try { await sb.auth.mfa.unenroll({ factorId: f.id }); } catch (e) { /* rien */ }
        }
        const { data: en, error: e2 } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: `BORDZZ ${new Date().toISOString().slice(0, 16)}` });
        if (e2) throw e2;
        factorId = en.id;
        const qr = String(en.totp.qr_code || '');
        $('[data-mfa-qr]').src = qr.startsWith('<svg') ? `data:image/svg+xml;utf-8,${encodeURIComponent(qr)}` : qr;
        $('[data-mfa-secret]').textContent = String(en.totp.secret || '').replace(/(.{4})/g, '$1 ').trim();
        $('[data-mfa-enroll]').hidden = false;
        $('[data-mfa-lead]').textContent = 'Pour protéger les projets de vos clients, l\'équipe confirme chaque connexion avec un code à 6 chiffres.';
      }
    } catch (e) {
      const m = String((e && e.message) || e);
      toast(/disabled|not enabled/i.test(m)
        ? 'La double authentification est désactivée dans Supabase (Authentication → Multi-Factor → TOTP).'
        : fr(e));
      return;
    }
    input.focus();
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const code = input.value.replace(/\D/g, '');
      if (code.length !== 6) { toast('Le code fait 6 chiffres.'); return; }
      submit.disabled = true;
      try {
        const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code });
        if (error) throw error;
        location.reload();
      } catch (e) {
        const m = String((e && e.message) || e);
        input.select();
        fail(/invalid|code/i.test(m) ? 'Code incorrect ou expiré : réessayez avec le code affiché maintenant.' : e);
      }
    });
  }

  /* ======================================================================
     DEVIS ET FACTURES (équipe)
     - Devis : la liste et ses chiffres ; la fiche d'un devis (titres de
       partie, options, temps et frais réels par ligne, prix conseillés,
       rentabilité, aperçu en direct, enregistrement automatique, envoi,
       relance, accord, factures, avoirs) ;
     - Modèles : partir d'un aftermovie, d'un clip… (temps estimés) ;
     - Tarifs : ce que coûte une heure de travail, et le taux à vendre ;
     - Clients, catalogue, réglages.
     Les règles (numérotation sans trou, devis figé une fois accepté,
     factures jamais modifiées) sont dans la base : supabase/schema.sql,
     partie « DEVIS ET FACTURES ». La page du client est devis/index.html
     (même calcul des totaux).
     ====================================================================== */
  const DV_UNITS = ['forfait', 'jour', 'demi-journée', 'heure', 'nuit', 'kit / jour', 'personne', 'vidéo', 'pièce', 'repas', 'km', 'mois'];
  // Une ligne : son prix (quantité × prix unitaire), puis sa remise (100 % = offert)
  const dvLineGross = (l) => dvR2(numOr(l.qty, 1) * numOr(l.unit_price, 0));
  const dvLineNet = (l) => dvR2(dvLineGross(l) * (1 - Math.min(100, Math.max(0, numOr(l.discount, 0))) / 100));
  const dvIsItem = (l) => l && l.kind !== 'section' && l.kind !== 'note';
  const DV_STATUS = {
    draft: ['Brouillon', ''], sent: ['Envoyé', 'wait'], viewed: ['Vu par le client', 'wait'], accepted: ['Accepté', 'ok'],
    invoiced: ['Facturé', 'ok'], paid: ['Payé', 'ok'], refused: ['Refusé', 'off'], expired: ['Expiré', 'off'], cancelled: ['Annulé', 'off'],
  };
  const DV_KIND = { acompte: 'Facture d\'acompte', solde: 'Facture de solde', totale: 'Facture', avoir: 'Avoir' };
  const DV_EDITABLE = ['draft', 'sent', 'viewed', 'expired'];
  const DV_EUR = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
  const DV_EUR0 = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const eur = (x) => DV_EUR.format(Number(x || 0));
  const eur0 = (x) => DV_EUR0.format(Number(x || 0));
  const dvR2 = (x) => (x < 0 ? -1 : 1) * Math.round(Math.abs(x) * 100 + 1e-6) / 100;

  // Un petit calcul dans les champs : « 2*450 », « 1200/3 », « (8+4)*2 » (sans eval)
  function dvCalc(src) {
    let i = 0;
    const num = () => {
      const m = /^\d*\.?\d+/.exec(src.slice(i));
      if (!m) throw new Error('nombre');
      i += m[0].length;
      return Number(m[0]);
    };
    const factor = () => {
      if (src[i] === '-') { i += 1; return -factor(); }
      if (src[i] === '+') { i += 1; return factor(); }
      if (src[i] === '(') {
        i += 1;
        const v = expr();
        if (src[i] !== ')') throw new Error('parenthèse');
        i += 1;
        return v;
      }
      return num();
    };
    const term = () => {
      let v = factor();
      while (src[i] === '*' || src[i] === '/') {
        const op = src[i];
        i += 1;
        const r = factor();
        v = op === '*' ? v * r : v / r;
      }
      return v;
    };
    function expr() {
      let v = term();
      while (src[i] === '+' || src[i] === '-') {
        const op = src[i];
        i += 1;
        const r = term();
        v = op === '+' ? v + r : v - r;
      }
      return v;
    }
    try {
      const v = expr();
      return i === src.length && Number.isFinite(v) ? v : NaN;
    } catch (e) {
      return NaN;
    }
  }
  // « 1 200,50 », « 1200.5 », « 2*450 » → nombre ; vide → null ; illisible → NaN
  const dvNum = (s) => {
    let t = String(s === null || s === undefined ? '' : s).replace(/[\s\u00a0\u202f€%]/g, '');
    // Les unités tapées par habitude ne gênent pas : « 50 % », « 7 h », « 120 jours », « 300 €/mois », « 4 personnes »
    t = t.replace(/(\/|par)?(heures?|h|jours?|j|mois|ans?|personnes?|pers|euros?|eur|ht|ttc)$/i, '');
    const hm = /^(\d+)h(\d{1,2})$/i.exec(t);
    if (hm) return Number(hm[1]) + Number(hm[2]) / 60;
    // « 1.200 » ou « 12.500,50 » : des points pour les milliers, comme on l'écrit souvent en France
    if (/^-?[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '');
    t = t.replace(/,/g, '.').replace(/[x×]/g, '*');
    if (t === '') return null;
    if (/^[-+]?\d*\.?\d+$/.test(t)) return Number(t);
    if (/^[\d.+\-*/()]+$/.test(t)) return dvCalc(t);
    return NaN;
  };
  const dvIsCalc = (s) => /[+*/x×()]|\d\s*-/.test(String(s || '').trim().replace(/^[-+]/, ''));
  const numOr = (s, d) => { const v = dvNum(s); return v === null || Number.isNaN(v) ? d : v; };
  const dvNumTxt = (n) => (n === null || n === undefined || n === '' ? '' : String(typeof n === 'string' && /^-?\d+(\.\d+)?$/.test(n) ? Number(n) : n).replace('.', ','));
  const dvToday = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const dvAddDays = (iso, n) => {
    const d = new Date(`${iso}T12:00:00`);
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const dvDate = (s) => (s ? new Date(String(s).length === 10 ? `${s}T12:00:00` : s).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
  const dvWhen = (s) => (s ? `${dvDate(s)} à ${hour(s)}` : '—');
  const dvPct = (x) => `${Number(x || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %`;
  const dvHours = (h) => `${Number(h || 0).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} h`;
  const dvAgo = (ms) => {
    const m = Math.round((Date.now() - ms) / 60000);
    if (m < 2) return 'à l\'instant';
    if (m < 60) return `il y a ${m} min`;
    if (m < 48 * 60) return `il y a ${Math.round(m / 60)} h`;
    return `il y a ${Math.round(m / 1440)} jours`;
  };

  // Les totaux : même calcul que la base (_quote_totals) et que la page du client.
  // v.cost_rate : ce que coûte une heure de travail (interne) ; les titres de partie ne comptent pas.
  function dvTotals(lines, v) {
    let sub = 0;
    let opt = 0;
    let direct = 0;
    let hrs = 0;
    let hasCost = false;
    let hasHours = false;
    let gross = 0;
    for (const l of lines) {
      if (!dvIsItem(l)) continue;
      const q = numOr(l.qty, 1);
      const line = dvLineNet(l);
      if (l.optional && !l.included) { opt += line; continue; }
      gross += dvLineGross(l);
      sub += line;
      const c = dvNum(l.unit_cost);
      if (c !== null && !Number.isNaN(c)) { direct += dvR2(q * c); hasCost = true; }
      const h = dvNum(l.hours);
      if (h !== null && !Number.isNaN(h)) { hrs += q * h; hasHours = true; }
    }
    sub = dvR2(sub);
    gross = dvR2(gross);
    const discount = dvR2((sub * numOr(v.discount_pct, 0)) / 100);
    const net = dvR2(sub - discount);
    const vat = v.vat_mode === 'assujetti' ? dvR2((net * numOr(v.vat_rate, 0)) / 100) : 0;
    const total = dvR2(net + vat);
    const rate = dvNum(v.cost_rate);
    const rateOk = rate !== null && !Number.isNaN(rate);
    const ctime = hasHours && rateOk ? dvR2(hrs * rate) : 0;
    const known = hasCost || (hasHours && rateOk);
    return {
      gross, offered: dvR2(gross - sub),
      subtotal: sub, discount, net, vat, total, deposit: dvR2((total * numOr(v.deposit_pct, 0)) / 100), options_left: dvR2(opt),
      hours: hasHours ? dvR2(hrs) : null, cost_direct: hasCost ? dvR2(direct) : null, cost_time: hasHours && rateOk ? ctime : null,
      cost: known ? dvR2(direct + ctime) : null, margin: known ? dvR2(net - direct - ctime) : null,
      hour_rate: hasHours && hrs > 0 ? dvR2((net - direct) / hrs) : null,
    };
  }

  // Prix unitaire conseillé : temps × taux de vente + frais (majorés), arrondi au-delà de 50 €
  function dvSuggest(l, r) {
    if (!dvIsItem(l)) return null;
    const h = dvNum(l.hours);
    const c = dvNum(l.unit_cost);
    const hOk = h !== null && !Number.isNaN(h) && h > 0;
    const cOk = c !== null && !Number.isNaN(c) && c > 0;
    if (!hOk && !cOk) return null;
    if (hOk && !(r.sell > 0)) return null;
    const unit = (hOk ? h * r.sell : 0) + (cOk ? c * (1 + (r.markup || 0) / 100) : 0);
    if (unit >= 50 && r.roundTo > 1) return Math.max(r.roundTo, Math.round(unit / r.roundTo) * r.roundTo);
    return dvR2(unit);
  }

  // Petit constructeur d'éléments (le texte n'est jamais interprété comme du HTML)
  function hx(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'value') e.value = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat(3)) {
      if (c === null || c === undefined || c === false || c === '') continue;
      e.append(c && c.nodeType ? c : String(c));
    }
    return e;
  }

  // Remplace le contenu d'un élément ; ignore les morceaux vides (sinon « null » s'écrirait en toutes lettres)
  const put = (el, ...kids) => el.replaceChildren(...kids.flat(3).filter((k) => k !== null && k !== undefined && k !== false && k !== ''));

  /* ---------- Le calcul des tarifs (onglet « Tarifs ») ---------- */
  const PR_DEFAULT = {
    fixed: [
      { label: 'Assurance (responsabilité civile, matériel)', amount: '', per: 'an' },
      { label: 'Logiciels et abonnements (montage, musique, stockage)', amount: '', per: 'mois' },
      { label: 'Banque', amount: '', per: 'mois' },
      { label: 'Site, nom de domaine, mails', amount: '', per: 'an' },
      { label: 'Téléphone et internet', amount: '', per: 'mois' },
      { label: 'Comptabilité, adhésions', amount: '', per: 'an' },
      { label: 'Petit matériel, consommables, réparations', amount: '', per: 'an' },
    ],
    gear: [
      { label: 'Caméras', price: '', years: '4' },
      { label: 'Optiques', price: '', years: '6' },
      { label: 'Son (micros, enregistreur)', price: '', years: '5' },
      { label: 'Lumière', price: '', years: '5' },
      { label: 'Drone', price: '', years: '3' },
      { label: 'Ordinateurs de montage', price: '', years: '4' },
      { label: 'Disques et stockage', price: '', years: '3' },
    ],
    people: '4', pay_month: '', pay_months: '12', social_pct: '0',
    days_year: '120', hours_day: '7', billable_pct: '50',
    margin_pct: '15', frais_markup: '0', round_to: '5', sell_override: '',
  };
  const prModel = (m) => ({ ...JSON.parse(JSON.stringify(PR_DEFAULT)), ...(m && typeof m === 'object' ? JSON.parse(JSON.stringify(m)) : {}) });
  function prCompute(m) {
    const n = (x) => numOr(x, 0);
    const fixed = (m.fixed || []).reduce((s, r) => s + n(r.amount) * (r.per === 'mois' ? 12 : 1), 0);
    const gear = (m.gear || []).reduce((s, r) => s + (n(r.years) > 0 ? n(r.price) / n(r.years) : 0), 0);
    const pay = n(m.people) * n(m.pay_month) * n(m.pay_months) * (1 + n(m.social_pct) / 100);
    const total = fixed + gear + pay;
    const hd = n(m.hours_day) || 7;
    const hours = n(m.people) * n(m.days_year) * hd * (n(m.billable_pct) / 100);
    const cost = hours > 0 ? total / hours : 0;
    const advised = cost * (1 + n(m.margin_pct) / 100);
    const sell = n(m.sell_override) > 0 ? n(m.sell_override) : advised;
    return {
      fixed, gear, pay, total, hours, hd, cost: dvR2(cost), advised: dvR2(advised), sell: dvR2(sell),
      target: total * (1 + n(m.margin_pct) / 100),
      breakeven: sell > 0 && total > 0 ? total / 12 / (sell * hd) : null,
      weekly: hd * 5 * (n(m.billable_pct) / 100),
    };
  }

  // Tarifs : un nombre illisible compterait pour 0 ; on le signale
  function prWarn(m) {
    const values = [...(m.fixed || []).map((r) => r.amount), ...(m.gear || []).flatMap((r) => [r.price, r.years]),
      m.people, m.pay_month, m.pay_months, m.social_pct, m.days_year, m.hours_day, m.billable_pct, m.margin_pct, m.frais_markup, m.sell_override];
    const n = values.filter((x) => Number.isNaN(dvNum(x))).length;
    if (!n) return null;
    return hx('p', { class: 'prc__warn', text: `${plural(n, 'nombre illisible', 'nombres illisibles')} (en rouge) : ${n > 1 ? 'ils comptent' : 'il compte'} pour 0. Écrivez juste le nombre, par exemple 1200 ou 1 200,50.` });
  }

  function dvLive(sb) {
    const q = async (p) => { const { data, error } = await p; if (error) throw error; return data; };
    return {
      async loadAll() {
        const [quotes, invoices, clients, catalog, org, pricing, templates, rental] = await Promise.all([
          q(sb.from('quotes').select('*').order('created_at', { ascending: false })),
          q(sb.from('invoices').select('*').order('issued_at')),
          q(sb.from('clients').select('*').order('created_at')),
          q(sb.from('catalog_items').select('*').order('sort').order('created_at')),
          q(sb.from('org_settings').select('*').eq('id', 1).maybeSingle()),
          q(sb.from('pricing').select('*').eq('id', 1).maybeSingle()),
          q(sb.from('quote_templates').select('*').order('sort').order('created_at')),
          q(sb.from('rental_items').select('*').order('sort').order('created_at')),
        ]);
        return { quotes: quotes || [], invoices: invoices || [], clients: clients || [], catalog: catalog || [], org: org || {}, pricing: pricing || {}, templates: templates || [], rental: rental || [] };
      },
      rpc: (fn, args) => q(sb.rpc(fn, args)),
      insert: (t, row) => q(sb.from(t).insert(row).select().single()),
      update: (t, id, patch) => q(sb.from(t).update(patch).eq('id', id).select().single()),
      remove: (t, id) => q(sb.from(t).delete().eq('id', id)),
    };
  }

  async function startDevis(api, firstId, me = {}) {
    show('devis');
    document.title = 'Devis et factures · BORDZZ';
    const stateEl = $('[data-dv-state]');
    const panes = Object.fromEntries($$('[data-dv-pane]').map((p) => [p.dataset.dvPane, p]));
    let D = { quotes: [], invoices: [], clients: [], catalog: [], org: {}, pricing: {}, templates: [], rental: [] };
    let tab = 'quotes';
    let filter = localStorage.getItem('bz-dv-filter') || 'open';
    let search = '';
    let cur = null; // la fiche ouverte (copie de travail)
    let dirty = false;
    let busy = false;
    let rev = 0; // compteur de changements (l'enregistrement automatique ne perd rien de ce qui est tapé pendant l'envoi)
    let autoT = 0;
    let savingP = null;
    let savedAt = null;
    let saveErr = '';
    let previewLive = false;
    let previewT = 0;
    let backupT = 0;
    let refreshSide = () => {};
    let updLines = () => {};
    const BACKUP = 'bz-dv-brouillon';
    const PREVIEW = 'bz-devis-apercu';
    let moreOpen = false;
    // Devis préparé depuis une demande du site : le client, le lieu, la date sont déjà là
    let prefill = null;
    try { prefill = JSON.parse(sessionStorage.getItem('bz-dv-prefill') || 'null'); sessionStorage.removeItem('bz-dv-prefill'); } catch (e) { prefill = null; }

    const byId = (id) => D.quotes.find((x) => x.id === id);
    const invOf = (id) => D.invoices.filter((i) => i.quote_id === id);
    const who = (c) => (c && (c.org || c.name)) || 'Sans client';
    const late = (q) => ['sent', 'viewed'].includes(q.status) && q.sent_at && Date.now() - new Date(q.sent_at) > 7 * 864e5;
    const lateInv = (i) => i.kind !== 'avoir' && !i.cancelled_at && !i.paid_at && i.due && i.due < dvToday();
    const pr = () => D.pricing || {};
    const hasRates = () => Number(pr().sell_hour) > 0;
    const ratesOf = (c) => ({
      cost: numOr(c && c.cost_rate, null), sell: numOr(c && c.sell_rate, null),
      markup: Number(pr().frais_markup || 0), roundTo: Number(pr().round_to || 5),
    });
    const newItem = () => ({ label: '', description: '', qty: '1', unit: 'forfait', unit_price: '', unit_cost: '', hours: '', discount: '', optional: false, included: true });
    const unitList = () => hx('datalist', { id: 'dv-units' }, DV_UNITS.map((u) => hx('option', { value: u })));
    const isBlankLine = (l) => l.kind !== 'section' && !String(l.label || '').trim() && dvNum(l.unit_price) === null && dvNum(l.hours) === null;

    window.addEventListener('beforeunload', (e) => { if (dirty && !(cur && cur.id && cur.status === 'draft')) { e.preventDefault(); e.returnValue = ''; } });

    /* ---------- Une question avant une action ---------- */
    const askDlg = $('[data-dv-ask]');
    function ask({ title, text = '', fields = [], ok = 'Confirmer', danger = false }) {
      return new Promise((resolve) => {
        $('[data-dva-title]').textContent = title;
        $('[data-dva-text]').textContent = text;
        $('[data-dva-text]').hidden = !text;
        $('[data-dva-err]').textContent = '';
        const okBtn = $('[data-dva-ok]');
        okBtn.textContent = ok;
        okBtn.className = danger ? 'btn btn--danger' : 'btn btn--rec';
        const inputs = {};
        $('[data-dva-fields]').replaceChildren(...fields.map((f) => {
          let input;
          if (f.type === 'select') input = hx('select', {}, f.options.map(([v, l]) => hx('option', { value: v, text: l })));
          else if (f.type === 'textarea') input = hx('textarea', { rows: String(f.rows || 3), maxlength: f.max || 1000 });
          else if (f.type === 'checkbox') input = hx('input', { type: 'checkbox' });
          else input = hx('input', { type: f.type || 'text', maxlength: f.max || 200, autocomplete: 'off' });
          if (f.type === 'checkbox') input.checked = !!f.value;
          else if (f.value !== undefined) input.value = f.value;
          inputs[f.key] = input;
          if (f.type === 'checkbox') return hx('label', { class: 'dva__check' }, input, hx('span', { text: f.label }));
          return hx('label', { class: 'field field--paper' }, hx('span', { text: f.label }), input);
        }));
        const done = () => {
          askDlg.removeEventListener('close', done);
          if (askDlg.returnValue !== 'ok') { resolve(null); return; }
          const out = {};
          for (const [k, i] of Object.entries(inputs)) out[k] = i.type === 'checkbox' ? i.checked : i.value.trim();
          resolve(out);
        };
        askDlg.addEventListener('close', done);
        askDlg.returnValue = '';
        askDlg.showModal();
        const first = Object.values(inputs)[0];
        if (first) first.focus();
      });
    }

    async function act(label, fn, okMsg) {
      if (busy) { toast('Un instant : une action est en cours.'); return null; }
      if (savingP) await savingP;
      busy = true;
      stateEl.textContent = `${label}…`;
      try {
        const r = await fn();
        if (okMsg) toast(okMsg, true);
        // Une fonction qui ne renvoie rien répond « null » ou « » selon la version du serveur : c'est une réussite
        return r === undefined || r === null || r === '' ? true : r;
      } catch (e) {
        toast(fr(e));
        return null;
      } finally {
        busy = false;
        stateEl.textContent = '';
      }
    }

    async function reload() {
      D = await api.loadAll();
    }

    /* ---------- Onglets ---------- */
    function setTab(t, { push = true } = {}) {
      tab = t;
      const top = ['edit', 'new'].includes(t) ? 'quotes' : t;
      $$('[data-dv-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.dvTab === top)));
      Object.entries(panes).forEach(([k, p]) => { p.hidden = k !== t; });
      if (t === 'quotes') renderList();
      if (t === 'new') renderChooser();
      if (t === 'clients') renderClients();
      if (t === 'catalog') renderCatalog();
      if (t === 'pricing') renderPricing();
      if (t === 'settings') renderSettings();
      if (push && !['edit', 'new'].includes(t)) history.replaceState(null, '', `?devis${t === 'quotes' ? '' : `&onglet=${t}`}`);
      window.scrollTo(0, 0);
    }
    function leaveEditor() {
      if (dirty && !(cur && cur.id && cur.status === 'draft') && !window.confirm('Des changements ne sont pas enregistrés. Les abandonner ?')) return false;
      if (dirty && cur && cur.id && cur.status === 'draft') autoSave();
      dirty = false;
      cur = null;
      previewLive = false;
      return true;
    }
    $$('[data-dv-tab]').forEach((b) => b.addEventListener('click', () => {
      if (tab === 'edit' && !leaveEditor()) return;
      setTab(b.dataset.dvTab);
    }));

    /* ---------- Enregistrer ---------- */
    function payload() {
      const n = (x) => { const v = dvNum(x); return v === null || Number.isNaN(v) ? '' : dvR2(v); };
      return {
        id: cur.id, client_id: cur.client_id, save_client: cur.save_client, client: cur.client,
        title: cur.title, event_date: cur.event_date || '', event_end: cur.event_end || '', event_place: cur.event_place, intro: cur.intro,
        event_note: cur.event_note || '', deliverables: cur.deliverables || '', gift_note: cur.gift_note || '',
        lines: cur.lines.filter((l) => String(l.label || '').trim()).map((l) => (l.kind === 'section' || l.kind === 'note' ? { kind: l.kind, label: l.label } : {
          label: l.label, description: l.description, qty: n(l.qty) === '' ? 1 : n(l.qty), unit: String(l.unit || '').trim() || 'forfait',
          unit_price: n(l.unit_price) === '' ? 0 : n(l.unit_price), unit_cost: n(l.unit_cost), hours: n(l.hours), discount: n(l.discount) === '' ? 0 : n(l.discount),
          optional: !!l.optional, included: !l.optional || !!l.included,
        })),
        discount_pct: n(cur.discount_pct) === '' ? 0 : n(cur.discount_pct), discount_label: cur.discount_label,
        deposit_pct: n(cur.deposit_pct), vat_mode: cur.vat_mode, vat_rate: n(cur.vat_rate), rounds_allowed: cur.rounds_allowed,
        auto_project: cur.auto_project, valid_until: cur.valid_until, notes: cur.notes, internal_notes: cur.internal_notes,
        cost_rate: n(cur.cost_rate), sell_rate: n(cur.sell_rate),
      };
    }
    function check() {
      for (const l of cur.lines) {
        if (!dvIsItem(l) || !String(l.label || '').trim()) continue;
        for (const [k, w] of [['qty', 'quantité'], ['unit_price', 'prix'], ['unit_cost', 'frais'], ['hours', 'temps'], ['discount', 'remise']]) {
          if (Number.isNaN(dvNum(l[k]))) return `« ${l.label} » : ${w} illisible.`;
        }
        if (numOr(l.discount, 0) < 0 || numOr(l.discount, 0) > 100) return `« ${l.label} » : la remise va de 0 à 100 %.`;
      }
      for (const k of ['discount_pct', 'deposit_pct', 'vat_rate', 'cost_rate', 'sell_rate']) if (Number.isNaN(dvNum(cur[k]))) return 'Un nombre des conditions ou des taux est illisible.';
      if (cur.client.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cur.client.email.trim())) return 'L\'email du client n\'a pas l\'air valide.';
      return '';
    }

    function markSaveState() {
      const st = $('[data-dv-dirty]');
      if (!st || !cur) return;
      let txt;
      if (savingP) txt = 'Enregistrement…';
      else if (saveErr) txt = saveErr;
      else if (dirty && cur.id && cur.status === 'draft') txt = 'Enregistrement automatique…';
      else if (dirty && !cur.id) txt = 'Pas encore enregistré';
      else if (dirty) txt = 'Changements non enregistrés';
      else if (savedAt) txt = `Enregistré à ${savedAt.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
      else txt = cur.id ? 'Tout est enregistré' : 'Pas encore enregistré';
      st.textContent = txt;
      st.classList.toggle('is-dirty', (dirty && !(cur.id && cur.status === 'draft')) || !cur.id || !!saveErr);
    }

    // Un changement dans la fiche : totaux, panneau de droite, enregistrement automatique, aperçu, copie de secours
    function change({ side = true } = {}) {
      rev += 1;
      dirty = true;
      saveErr = '';
      updLines();
      if (side) refreshSide();
      markSaveState();
      clearTimeout(autoT);
      if (cur.id && cur.status === 'draft') autoT = setTimeout(autoSave, 2000);
      if (previewLive) { clearTimeout(previewT); previewT = setTimeout(writePreview, 350); }
      if (!cur.id) { clearTimeout(backupT); backupT = setTimeout(writeBackup, 800); }
    }

    // Enregistrement automatique des brouillons (sans redessiner la fiche : on garde le curseur où il est)
    async function autoSave() {
      clearTimeout(autoT);
      if (!cur || !cur.id || cur.status !== 'draft' || !dirty || savingP || busy) return;
      if (check()) { saveErr = check(); markSaveState(); return; }
      const mine = rev;
      const id = cur.id;
      const body = payload();
      savingP = (async () => {
        markSaveState();
        try {
          await api.rpc('quote_save', { p: body });
          if (cur && cur.id === id && rev === mine) dirty = false;
          savedAt = new Date();
          saveErr = '';
          await reload();
          const q = byId(id);
          if (cur && cur.id === id && q) { cur.client_id = q.client_id; cur.totals = q.totals; cur.revision = q.revision; }
        } catch (e) {
          saveErr = `Pas enregistré : ${fr(e)}`;
        }
      })();
      await savingP;
      savingP = null;
      if (cur && cur.id === id) { markSaveState(); refreshSide(); }
    }

    async function save({ quiet = false } = {}) {
      if (savingP) await savingP;
      const err = check();
      if (err) { toast(err); return false; }
      const wasNew = !cur.id;
      const id = await act('Enregistrement', () => api.rpc('quote_save', { p: payload() }));
      if (!id) return false;
      dirty = false;
      savedAt = new Date();
      if (wasNew) { try { localStorage.removeItem(BACKUP); } catch (e) { /* rien */ } }
      await reload();
      cur = fromRow(byId(id));
      history.replaceState(null, '', `?devis=${id}`);
      renderEdit();
      if (!quiet) toast(wasNew ? `Devis ${cur.number} créé : il s'enregistre maintenant tout seul.` : 'Devis enregistré.', true);
      return true;
    }
    async function ensureSaved() {
      if (savingP) await savingP;
      if (!cur.id || dirty) return save({ quiet: true });
      return true;
    }

    document.addEventListener('keydown', (e) => {
      if (tab !== 'edit' || !cur || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      if (cur.id && cur.status === 'draft') { dirty = true; autoSave(); } else if (DV_EDITABLE.includes(cur.status) || dirty) save();
    });

    /* ---------- Copie de secours d'un devis pas encore créé, et aperçu en direct ---------- */
    function writeBackup() {
      if (!cur || cur.id) return;
      const empty = !cur.title && !cur.client.org && !cur.client.name && cur.lines.every(isBlankLine);
      try {
        if (empty) localStorage.removeItem(BACKUP);
        else localStorage.setItem(BACKUP, JSON.stringify({ at: Date.now(), cur }));
      } catch (e) { /* rien */ }
    }
    function readBackup() {
      try {
        const b = JSON.parse(localStorage.getItem(BACKUP) || 'null');
        if (b && b.cur && Date.now() - b.at < 14 * 864e5) return b;
      } catch (e) { /* rien */ }
      return null;
    }
    function buildView() {
      const t = dvTotals(cur.lines, cur);
      const p = payload();
      return {
        number: cur.number || `${(D.org && D.org.quote_prefix) || 'D'}-…`, status: 'draft', revision: cur.revision || 0, title: p.title, event_date: p.event_date || null,
        event_end: p.event_end || null, event_note: p.event_note, deliverables: p.deliverables, gift_note: p.gift_note,
        event_place: p.event_place, intro: p.intro, notes: p.notes, rounds_allowed: Number(p.rounds_allowed) || 0, valid_until: p.valid_until,
        date: new Date().toISOString(), client: { org: p.client.org, name: p.client.name, address: p.client.address, siren: p.client.siren, is_pro: p.client.is_pro },
        lines: p.lines.map(({ unit_cost: _c, hours: _h, ...l }) => l), discount_pct: p.discount_pct, discount_label: p.discount_label,
        deposit_pct: p.deposit_pct === '' ? 0 : p.deposit_pct, vat_mode: p.vat_mode, vat_rate: p.vat_rate === '' ? 0 : p.vat_rate,
        totals: { gross: t.gross, offered: t.offered, subtotal: t.subtotal, discount: t.discount, net: t.net, vat: t.vat, total: t.total, deposit: t.deposit, options_left: t.options_left },
        invoices: [], requests: [], org: D.org, at: Date.now(),
      };
    }
    function writePreview() {
      if (!cur) return;
      try { localStorage.setItem(PREVIEW, JSON.stringify(buildView())); } catch (e) { /* rien */ }
    }
    function preview() {
      writePreview();
      previewLive = true;
      window.open('../devis/?apercu', '_blank', 'noopener');
      toast('Aperçu ouvert dans un nouvel onglet : il suit vos changements en direct.', true);
    }

    /* ======================================================================
       LA LISTE
       ====================================================================== */
    const FILTERS = [
      ['open', 'En cours', (q) => ['draft', 'sent', 'viewed', 'accepted', 'invoiced'].includes(q.status)],
      ['follow', 'À relancer', (q) => late(q) || invOf(q.id).some(lateInv) || (q.messages || []).some((m) => m.from === 'client' && new Date(m.at) > new Date(q.updated_at) - 1000)],
      ['draft', 'Brouillons', (q) => q.status === 'draft'],
      ['wait', 'En attente', (q) => ['sent', 'viewed'].includes(q.status)],
      ['signed', 'Signés', (q) => ['accepted', 'invoiced', 'paid'].includes(q.status)],
      ['closed', 'Clos', (q) => ['paid', 'refused', 'expired', 'cancelled'].includes(q.status)],
      ['all', 'Tous', () => true],
    ];
    const lastAsk = (q) => (q.messages || []).filter((m) => m.from === 'client').pop();

    function kpis() {
      const y = String(new Date().getFullYear());
      const signedAll = D.quotes.filter((q) => ['accepted', 'invoiced', 'paid'].includes(q.status));
      const signed = signedAll.filter((q) => String(q.accepted_at || '').startsWith(y));
      const wait = D.quotes.filter((q) => ['sent', 'viewed'].includes(q.status));
      const unpaid = D.invoices.filter((i) => i.kind !== 'avoir' && !i.cancelled_at && !i.paid_at);
      const decided = D.quotes.filter((q) => q.sent_at && ['accepted', 'invoiced', 'paid', 'refused', 'expired'].includes(q.status));
      const timed = signedAll.filter((q) => q.totals && Number(q.totals.hours) > 0);
      const sum = (a, f) => a.reduce((s, x) => s + Number(f(x) || 0), 0);
      const hours = sum(timed, (q) => q.totals.hours);
      const earned = sum(timed, (q) => Number(q.totals.net) - Number(q.totals.cost_direct || 0));
      const tile = (l, v, s, tone = '') => hx('div', { class: `st__kpi${tone ? ` is-${tone}` : ''}` }, hx('span', { class: 'st__kpi-l', text: l }), hx('span', { class: 'st__kpi-v', text: v }), hx('span', { class: 'st__kpi-s', text: s }));
      const rate = hours ? earned / hours : null;
      return hx('div', { class: 'st__kpis dv__kpis' },
        tile(`Signé en ${y}`, eur0(sum(signed, (q) => q.totals.total)), plural(signed.length, 'devis', 'devis')),
        tile('En attente de réponse', eur0(sum(wait, (q) => q.totals.total)), `${plural(wait.length, 'devis', 'devis')}${wait.filter(late).length ? ` · ${wait.filter(late).length} à relancer` : ''}`),
        tile('Factures à encaisser', eur0(sum(unpaid, (i) => i.total)), `${plural(unpaid.length, 'facture', 'factures')}${unpaid.filter(lateInv).length ? ` · ${unpaid.filter(lateInv).length} en retard` : ''}`, unpaid.some(lateInv) ? 'hot' : ''),
        tile('Taux de signature', decided.length ? `${Math.round((decided.filter((q) => ['accepted', 'invoiced', 'paid'].includes(q.status)).length / decided.length) * 100)} %` : '—', decided.length ? `sur ${plural(decided.length, 'devis', 'devis')} qui ont eu une réponse` : 'pas encore de réponse'),
        tile('Taux horaire réel', rate !== null ? `${eur0(rate)}/h` : '—', rate !== null ? `devis signés · objectif ${hasRates() ? `${eur0(pr().sell_hour)}/h` : 'à régler'}` : 'indiquez le temps passé sur les lignes',
          rate !== null && hasRates() ? (rate < Number(pr().cost_hour || 0) ? 'hot' : rate >= Number(pr().sell_hour) ? 'good' : '') : ''));
    }

    function renderList() {
      const pane = panes.quotes;
      const f = (FILTERS.find((x) => x[0] === filter) || FILTERS[0]);
      const s = search.toLowerCase();
      const rows = D.quotes.filter(f[2]).filter((q) => !s || [q.number, q.title, q.client.org, q.client.name, q.client.email].join(' ').toLowerCase().includes(s));
      const searchInput = hx('input', { type: 'search', placeholder: 'Chercher un client, un titre, un numéro…', 'aria-label': 'Chercher', value: search });
      searchInput.addEventListener('input', () => { search = searchInput.value; const pos = searchInput.selectionStart; renderList(); const n = $('.dv__search input', pane); n.focus(); n.setSelectionRange(pos, pos); });
      const list = hx('ol', { class: 'dv__list' }, rows.map((q) => {
        const [label, tone] = DV_STATUS[q.status] || [q.status, ''];
        const inv = invOf(q.id);
        const hints = [];
        const ask1 = lastAsk(q);
        if (ask1 && ['sent', 'viewed', 'expired'].includes(q.status) && new Date(ask1.at) > new Date(q.updated_at) - 1000) hints.push('demande du client');
        if (q.status === 'viewed') hints.push(`vu ${plural(q.view_count, 'fois', 'fois')}`);
        if (q.status === 'sent') hints.push('pas encore ouvert');
        if (late(q)) hints.push('à relancer');
        if (inv.some(lateInv)) hints.push('facture en retard');
        if (q.status === 'accepted' && !inv.length) hints.push('à facturer');
        if (q.revision) hints.push(`révision ${q.revision}`);
        const hr = q.totals && q.totals.hour_rate;
        return hx('li', {}, hx('button', { class: 'dvq', type: 'button', onclick: () => openQuote(q.id) },
          hx('span', { class: 'dvq__n' }, hx('b', { text: q.number }), hx('span', { text: dvDate(q.created_at) })),
          hx('span', { class: 'dvq__main' }, hx('span', { class: 'dvq__client', text: who(q.client) }), hx('span', { class: 'dvq__title', text: q.title || 'Sans titre' })),
          hx('span', { class: 'dvq__st' }, hx('span', { class: 'pcard__status', 'data-tone': tone, text: label }),
            hints.length ? hx('span', { class: `dvq__hint${hints.some((x) => /relancer|retard|facturer|demande/.test(x)) ? ' is-hot' : ''}`, text: hints.join(' · ') }) : null),
          hx('span', { class: 'dvq__amount' }, eur(q.totals && q.totals.total), hr !== null && hr !== undefined ? hx('small', { text: `≈ ${eur0(hr)}/h` }) : null)));
      }));
      put(pane,
        hasRates() ? null : hx('div', { class: 'dv__tip' },
          hx('p', {}, hx('b', { text: 'Combien vaut une heure de votre travail ? ' }), 'Réglez vos tarifs en quelques minutes : chaque devis vous proposera des prix conseillés et vous dira ce qu\'il vous paie de l\'heure.'),
          hx('button', { class: 'btn', type: 'button', onclick: () => setTab('pricing') }, 'Régler mes tarifs')),
        kpis(),
        hx('div', { class: 'dv__bar' },
          hx('div', { class: 'st__periods', role: 'group', 'aria-label': 'Filtre' }, FILTERS.map(([k, l, fn]) => {
            const n = D.quotes.filter(fn).length;
            return hx('button', { class: 'chip', type: 'button', 'aria-pressed': String(k === filter), onclick: () => { filter = k; localStorage.setItem('bz-dv-filter', k); renderList(); } }, `${l} · ${n}`);
          })),
          hx('div', { class: 'dv__search' }, searchInput),
          hx('button', { class: 'btn btn--rec', type: 'button', onclick: openNew }, 'Nouveau devis')),
        rows.length ? list : hx('p', { class: 'empty empty--hub', text: D.quotes.length ? 'Aucun devis dans cette liste.' : 'Pas encore de devis : « Nouveau devis » pour partir d\'un modèle (aftermovie, clip, concert…) ou de zéro.' }),
        hx('p', { class: 'pf__note', text: 'Chaque matin, un mail à la boîte de l\'équipe liste les devis sans réponse depuis 7 jours et les factures en retard. Une demande de modification d\'un client arrive aussi par mail.' }));
    }

    /* ======================================================================
       NOUVEAU DEVIS : vierge, copie de secours, ou modèle
       ====================================================================== */
    function blank() {
      const o = D.org || {};
      return {
        id: null, number: '', status: 'draft', client_id: null, save_client: true, revision: 0,
        client: { org: '', name: '', email: '', phone: '', address: '', siren: '', is_pro: true },
        title: '', event_date: '', event_end: '', event_place: '', event_note: '', deliverables: '', gift_note: '', intro: '', lines: [newItem()],
        discount_pct: '0', discount_label: '', deposit_pct: dvNumTxt(o.deposit_pct ?? 30), vat_mode: o.vat_mode || 'franchise', vat_rate: dvNumTxt(o.vat_rate ?? 20),
        rounds_allowed: 2, auto_project: true, valid_until: dvAddDays(dvToday(), Number(o.validity_days || 30)), notes: '', internal_notes: '',
        cost_rate: dvNumTxt(pr().cost_hour ?? ''), sell_rate: dvNumTxt(pr().sell_hour ?? ''), messages: [],
      };
    }
    function fromRow(q) {
      const c = JSON.parse(JSON.stringify(q));
      return {
        ...c,
        save_client: !!q.client_id,
        event_date: q.event_date || '', event_end: q.event_end || '', event_note: q.event_note || '', deliverables: q.deliverables || '', gift_note: q.gift_note || '',
        lines: q.lines.map((l) => (l.kind === 'section' || l.kind === 'note' ? { kind: l.kind, label: l.label } : {
          ...l, qty: dvNumTxt(l.qty), unit_price: dvNumTxt(l.unit_price), unit_cost: dvNumTxt(l.unit_cost), hours: dvNumTxt(l.hours),
          discount: Number(l.discount) ? dvNumTxt(l.discount) : '',
        })),
        discount_pct: dvNumTxt(q.discount_pct), deposit_pct: dvNumTxt(q.deposit_pct), vat_rate: dvNumTxt(q.vat_rate),
        cost_rate: dvNumTxt(q.cost_rate), sell_rate: dvNumTxt(q.sell_rate), messages: q.messages || [],
      };
    }
    // Une ligne de modèle ou de catalogue : sans prix, elle prend le prix conseillé
    function tplLine(l, c) {
      if (l.kind === 'section' || l.kind === 'note') return { kind: l.kind, label: l.label };
      const line = {
        label: l.label || '', description: l.description || '', qty: dvNumTxt(l.qty ?? 1), unit: l.unit || 'forfait',
        unit_price: dvNumTxt(l.unit_price ?? ''), unit_cost: dvNumTxt(l.unit_cost ?? ''), hours: dvNumTxt(l.hours ?? ''),
        discount: Number(l.discount) ? dvNumTxt(l.discount) : '',
        optional: !!l.optional, included: !!l.optional && !!l.included,
      };
      if (line.unit_price === '') { const s = dvSuggest(line, ratesOf(c)); if (s !== null) line.unit_price = dvNumTxt(s); }
      return line;
    }
    function fromTemplate(t) {
      const c = blank();
      const d = t.data || {};
      c.title = d.title || '';
      c.intro = d.intro || '';
      c.notes = d.notes || '';
      c.event_note = d.event_note || '';
      c.deliverables = d.deliverables || '';
      c.gift_note = d.gift_note || '';
      if (d.rounds_allowed !== undefined) c.rounds_allowed = d.rounds_allowed;
      if (d.deposit_pct !== undefined) c.deposit_pct = dvNumTxt(d.deposit_pct);
      c.lines = (d.lines || []).map((l) => tplLine(l, c));
      if (!c.lines.length) c.lines = [newItem()];
      return c;
    }
    function tplStats(t) {
      const c = blank();
      const lines = ((t.data && t.data.lines) || []).map((l) => tplLine(l, c));
      const tt = dvTotals(lines, c);
      return { n: lines.filter(dvIsItem).length, hours: tt.hours, total: tt.total, priced: lines.some((l) => dvIsItem(l) && dvNum(l.unit_price)) };
    }

    function openNew() {
      history.pushState(null, '', '?devis=nouveau');
      setTab('new', { push: false });
    }
    function startNew(c, { fromTpl = false } = {}) {
      if (prefill && !c.id && !c.client.email) {
        c.client = { ...c.client, name: prefill.name || c.client.name, email: prefill.email || c.client.email };
        c.event_place = c.event_place || prefill.place || '';
        if (prefill.title && !c.title) c.title = prefill.title;
        c.internal_notes = [c.internal_notes, `Demande du site${prefill.date ? ` (date : ${prefill.date})` : ''} : ${prefill.message || ''}`].filter(Boolean).join('\n').slice(0, 4000);
        prefill = null;
        fromTpl = true;
      }
      cur = c;
      rev = 0;
      dirty = fromTpl;
      savedAt = null;
      saveErr = '';
      previewLive = false;
      history.replaceState(null, '', '?devis=nouveau');
      setTab('edit', { push: false });
      renderEdit();
      if (fromTpl) writeBackup();
      const first = $('[data-dv-pane=edit] .dve__card input');
      if (first) first.focus();
    }

    function renderChooser() {
      const pane = panes.new;
      const b = readBackup();
      const card = (cls, title, text, meta, onclick, extra) => hx('div', { class: `dvt ${cls}` },
        hx('button', { class: 'dvt__go', type: 'button', onclick }, hx('span', { class: 'dvt__name', text: title }), hx('span', { class: 'dvt__desc', text }), meta ? hx('span', { class: 'dvt__meta', text: meta }) : null),
        extra || null);
      put(pane,
        hx('div', { class: 'dve__head' },
          hx('button', { class: 'link', type: 'button', onclick: () => { history.pushState(null, '', '?devis'); setTab('quotes', { push: false }); } }, '← Tous les devis'),
          hx('h2', { class: 'dve__title', text: 'Nouveau devis' }),
          prefill ? hx('p', { class: 'dve__lock is-warn', text: `Pour ${prefill.name} (demande du site) : son nom, son email et le lieu seront déjà remplis dans un devis vierge ou un modèle.` }) : null,
          hx('p', { class: 'st__hint', text: 'Partez d\'un modèle : les lignes arrivent avec leur temps estimé, et les prix sont calculés avec vos tarifs. Tout reste modifiable.' })),
        hasRates() ? null : hx('div', { class: 'dv__tip' },
          hx('p', {}, hx('b', { text: 'Pas encore de tarifs : ' }), 'les modèles arriveront sans prix. Réglez vos tarifs pour obtenir des prix conseillés.'),
          hx('button', { class: 'btn', type: 'button', onclick: () => setTab('pricing') }, 'Régler mes tarifs')),
        hx('div', { class: 'dvt__grid' },
          b ? card('is-backup', 'Reprendre le devis commencé', [who(b.cur.client), b.cur.title].filter((x) => x && x !== 'Sans client').join(' · ') || 'Sans titre',
            `Commencé ${dvAgo(b.at)}, pas encore enregistré`, () => startNew(b.cur, { fromTpl: true }),
            hx('button', { class: 'link dvt__drop', type: 'button', onclick: () => { try { localStorage.removeItem(BACKUP); } catch (e) { /* rien */ } renderChooser(); } }, 'Abandonner')) : null,
          card('is-blank', 'Devis vierge', 'Partir de zéro : vos lignes, ou celles du catalogue.', null, () => startNew(blank())),
          D.templates.map((t) => {
            const st = tplStats(t);
            const meta = [plural(st.n, 'ligne', 'lignes'), st.hours ? `${dvHours(st.hours)} estimées` : '', st.priced ? `≈ ${eur0(st.total)}` : ''].filter(Boolean).join(' · ');
            return card('', t.name, t.description, meta, () => startNew(fromTemplate(t), { fromTpl: true }));
          })),
        hx('p', { class: 'pf__note' }, 'Les modèles se gèrent dans l\'onglet Catalogue. Depuis un devis, « Enregistrer comme modèle » en crée un nouveau.'));
    }

    /* ======================================================================
       LA FICHE D'UN DEVIS
       ====================================================================== */
    function openQuote(id) {
      cur = fromRow(byId(id));
      dirty = false;
      rev = 0;
      savedAt = null;
      saveErr = '';
      previewLive = false;
      history.pushState(null, '', `?devis=${id}`);
      setTab('edit', { push: false });
      renderEdit();
    }
    function back() {
      if (!leaveEditor()) return;
      history.pushState(null, '', '?devis');
      setTab('quotes', { push: false });
    }
    window.addEventListener('popstate', () => {
      const id = new URLSearchParams(location.search).get('devis');
      if (tab === 'edit' && dirty && cur && cur.id && cur.status === 'draft') autoSave();
      if (id === 'nouveau') { setTab('new', { push: false }); return; }
      if (id && byId(id)) { cur = fromRow(byId(id)); dirty = false; setTab('edit', { push: false }); renderEdit(); return; }
      cur = null;
      dirty = false;
      setTab('quotes', { push: false });
    });

    // Un champ relié à la fiche ouverte. path : 'title', 'client.email'…
    function bind(input, path, { onChange, num = false, side = true } = {}) {
      const [a, b] = path.split('.');
      const get = () => (b ? cur[a][b] : cur[a]);
      const set = (v) => { if (b) cur[a][b] = v; else cur[a] = v; };
      if (input.type === 'checkbox') input.checked = !!get();
      else input.value = get() === null || get() === undefined ? '' : (num ? dvNumTxt(get()) : get());
      input.addEventListener(input.type === 'checkbox' || input.tagName === 'SELECT' ? 'change' : 'input', () => {
        set(input.type === 'checkbox' ? input.checked : input.value);
        change({ side });
        if (onChange) onChange();
      });
      if (num) {
        input.addEventListener('blur', () => {
          const v = dvNum(input.value);
          if (dvIsCalc(input.value) && v !== null && !Number.isNaN(v)) { input.value = dvNumTxt(dvR2(v)); set(input.value); change({ side }); }
        });
      }
      return input;
    }
    const fld = (label, input, cls = '') => hx('label', { class: `field ${cls}` }, hx('span', {}, label), input);
    const inp = (path, attrs = {}, opts = {}) => bind(hx('input', { type: 'text', autocomplete: 'off', ...attrs }), path, opts);
    const area = (path, rows = 3, attrs = {}) => bind(hx('textarea', { rows: String(rows), ...attrs }), path);

    function renderEdit() {
      const pane = panes.edit;
      const q = cur.id ? byId(cur.id) : null;
      const editable = DV_EDITABLE.includes(cur.status);
      const [stLabel, stTone] = DV_STATUS[cur.status] || ['', ''];

      /* --- Client --- */
      const pick = hx('select', { 'aria-label': 'Client du carnet' },
        hx('option', { value: '', text: cur.client_id ? '— Nouveau client —' : '— Nouveau client (ou choisir dans le carnet) —' }),
        D.clients.slice().sort((x, y) => who(x).localeCompare(who(y), 'fr')).map((c) => hx('option', { value: c.id, text: [c.org, c.name].filter(Boolean).join(' · ') })));
      pick.value = cur.client_id || '';
      pick.addEventListener('change', () => {
        const c = D.clients.find((x) => x.id === pick.value);
        cur.client_id = c ? c.id : null;
        cur.client = c ? { org: c.org, name: c.name, email: c.email, phone: c.phone, address: c.address, siren: c.siren, is_pro: c.is_pro } : blank().client;
        cur.save_client = !c ? true : cur.save_client;
        change();
        renderEdit();
      });
      const clientBox = hx('section', { class: 'dve__card', id: 'dve-client' },
        hx('h2', { class: 'st__h', text: 'Client' }),
        D.clients.length ? hx('label', { class: 'field dve__wide dve__pick' }, hx('span', {}, 'Carnet d\'adresses'), pick) : null,
        hx('div', { class: 'dve__grid' },
          fld('Structure (asso, festival, entreprise…)', inp('client.org', { maxlength: 200 })),
          fld('Contact (prénom et nom)', inp('client.name', { maxlength: 200, autocomplete: 'off' })),
          fld(hx('span', {}, 'Email ', hx('i', { text: '(pour envoyer le devis)' })), inp('client.email', { type: 'email', maxlength: 200 })),
          fld('Téléphone', inp('client.phone', { maxlength: 40 })),
          fld('Adresse', area('client.address', 2, { maxlength: 500 }), 'dve__wide'),
          fld(hx('span', {}, 'SIREN ', hx('i', { text: '(facultatif, pour les pros)' })), inp('client.siren', { maxlength: 20 })),
          hx('div', { class: 'dve__checks' },
            hx('label', { class: 'dve__check' }, bind(hx('input', { type: 'checkbox' }), 'client.is_pro'), hx('span', { text: 'Professionnel (entreprise, association, collectivité) : mentions de retard de paiement entre pros' })),
            hx('label', { class: 'dve__check' }, bind(hx('input', { type: 'checkbox' }), 'save_client'), hx('span', { text: cur.client_id ? 'Mettre à jour la fiche du carnet' : 'Ranger ce client dans le carnet' })))));

      /* --- Projet --- */
      const projectBox = hx('section', { class: 'dve__card', id: 'dve-projet' },
        hx('h2', { class: 'st__h', text: 'Projet' }),
        hx('div', { class: 'dve__grid' },
          fld(hx('span', {}, 'Titre du devis ', hx('i', { text: '(dans la ligne « Réf. »)' })), inp('title', { maxlength: 200, placeholder: 'Couverture vidéo' }), 'dve__wide'),
          fld('Début de l\'événement', inp('event_date', { type: 'date' })),
          fld(hx('span', {}, 'Fin ', hx('i', { text: '(si plusieurs jours)' })), inp('event_end', { type: 'date' })),
          fld('Lieu', inp('event_place', { maxlength: 200, placeholder: 'Saint-Brieuc' })),
          fld(hx('span', {}, 'Formule ', hx('i', { text: '(sous l\'événement)' })), inp('event_note', { maxlength: 300, placeholder: 'Formule Essentielle : 2 personnes sur site, 2 jours' })),
          fld(hx('span', {}, 'Livrables ', hx('i', { text: '(un par ligne, en haut du devis)' })), area('deliverables', 3, { maxlength: 2000, placeholder: '2 récaps quotidiens de 50 s à 1 min, livrés le lendemain avant 13h\nRushs envoyés en direct au fil de la journée' }), 'dve__wide'),
          fld(hx('span', {}, 'Mot d\'introduction ', hx('i', { text: '(en haut du devis)' })), area('intro', 3, { maxlength: 4000, placeholder: 'Bonjour Camille,\nVoici notre proposition pour…' }), 'dve__wide')));

      /* --- Lignes --- */
      const linesBox = hx('ol', { class: 'dvl__list' });
      let dragFrom = null;
      const move = (from, to) => {
        if (to < 0 || to >= cur.lines.length || from === to) return;
        const [m] = cur.lines.splice(from, 1);
        cur.lines.splice(to, 0, m);
        change();
        drawLines();
        const row = linesBox.children[to];
        if (row) { const f = row.querySelector('input'); if (f) f.focus(); }
      };
      const tool = (txt, label, fn, dis) => hx('button', { class: 'dvl__tool', type: 'button', 'aria-label': label, title: label, disabled: dis || !editable, onclick: fn }, txt);
      function dnd(row, i) {
        const grip = row.querySelector('.dvl__grip');
        grip.addEventListener('pointerdown', () => { if (editable) row.draggable = true; });
        grip.addEventListener('pointerup', () => { row.draggable = false; });
        row.addEventListener('dragstart', (e) => { dragFrom = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); row.classList.add('is-drag'); });
        row.addEventListener('dragend', () => { row.draggable = false; dragFrom = null; $$('.dvl__list > li', linesBox).forEach((r) => r.classList.remove('is-drag', 'drop-before', 'drop-after')); });
        row.addEventListener('dragover', (e) => {
          if (dragFrom === null) return;
          e.preventDefault();
          const r = row.getBoundingClientRect();
          const after = e.clientY > r.top + r.height / 2;
          row.classList.toggle('drop-before', !after);
          row.classList.toggle('drop-after', after);
        });
        row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after'));
        row.addEventListener('drop', (e) => {
          e.preventDefault();
          if (dragFrom === null) return;
          let to = i + (row.classList.contains('drop-after') ? 1 : 0);
          if (dragFrom < to) to -= 1;
          const from = dragFrom;
          dragFrom = null;
          move(from, to);
        });
        row.addEventListener('keydown', (e) => {
          if (!e.altKey || !editable) return;
          if (e.key === 'ArrowUp') { e.preventDefault(); move(i, i - 1); }
          if (e.key === 'ArrowDown') { e.preventDefault(); move(i, i + 1); }
        });
      }
      function sectionRow(l, i) {
        const label = hx('input', { type: 'text', class: 'dvs__label', placeholder: 'Titre de la partie (Tournage, Post-production…)', maxlength: 200, 'aria-label': 'Titre de la partie', value: l.label || '' });
        label.addEventListener('input', () => { l.label = label.value; change(); });
        const row = hx('li', { class: 'dvs', 'data-kind': 'section' },
          hx('button', { class: 'dvl__grip', type: 'button', title: 'Glisser pour déplacer (ou Alt + flèches)', 'aria-label': 'Déplacer', tabindex: '-1' }, '⋮⋮'),
          label,
          hx('span', { class: 'dvs__sub', 'data-sec-sub': '' }),
          hx('div', { class: 'dvl__tools' },
            tool('↑', 'Monter', () => move(i, i - 1), i === 0),
            tool('↓', 'Descendre', () => move(i, i + 1), i === cur.lines.length - 1),
            tool('×', 'Retirer le titre', () => { cur.lines.splice(i, 1); change(); drawLines(); })));
        dnd(row, i);
        if (!editable) row.querySelectorAll('input').forEach((x) => { x.disabled = true; });
        return row;
      }
      function noteRow(l, i) {
        const txt = hx('textarea', { class: 'dvn__text', rows: '1', maxlength: 600, 'aria-label': 'Note', placeholder: 'Une note dans le tableau (ex. « Hébergement et repas pris en charge par nos équipes. »)' });
        txt.value = l.label || '';
        txt.addEventListener('input', () => { l.label = txt.value; change(); });
        const row = hx('li', { class: 'dvs dvn', 'data-kind': 'note' },
          hx('button', { class: 'dvl__grip', type: 'button', title: 'Glisser pour déplacer (ou Alt + flèches)', 'aria-label': 'Déplacer', tabindex: '-1' }, '⋮⋮'),
          txt,
          hx('span', { class: 'dvs__sub', text: 'note' }),
          hx('div', { class: 'dvl__tools' },
            tool('↑', 'Monter', () => move(i, i - 1), i === 0),
            tool('↓', 'Descendre', () => move(i, i + 1), i === cur.lines.length - 1),
            tool('×', 'Retirer la note', () => { cur.lines.splice(i, 1); change(); drawLines(); })));
        dnd(row, i);
        if (!editable) txt.disabled = true;
        return row;
      }
      function itemRow(l, i) {
        const tot = hx('span', { class: 'dvl__tot' });
        const giftBtn = hx('button', { class: 'dvl__gift', type: 'button', disabled: !editable, title: 'Offrir cette ligne (remise de 100 %), ou revenir au prix' });
        const sug = hx('button', { class: 'dvl__sug', type: 'button', hidden: true });
        const rate = hx('span', { class: 'dvl__rate' });
        let pu;
        const upd = () => {
          const qn = dvNum(l.qty);
          const pn = dvNum(l.unit_price);
          const dn = numOr(l.discount, 0);
          tot.textContent = Number.isNaN(qn) || Number.isNaN(pn) ? '?' : dn >= 100 ? 'Offert' : `${eur(dvLineNet(l))}${dn > 0 ? ` (−${dvPct(dn)})` : ''}`;
          row.classList.toggle('is-off', !!l.optional && !l.included);
          row.classList.toggle('is-gift', dn >= 100);
          giftBtn.textContent = dn >= 100 ? '✓ Offert' : 'Offrir';
          giftBtn.classList.toggle('is-on', dn >= 100);
          const s = dvSuggest(l, ratesOf(cur));
          const h = dvNum(l.hours);
          pu.placeholder = s !== null ? dvNumTxt(s) : 'à fixer';
          if (s !== null && (pn === null || Math.abs(s - (pn || 0)) > 0.004)) {
            sug.hidden = false;
            sug.textContent = `Conseillé ${eur(s)}`;
            sug.title = 'Prix conseillé : temps × taux de vente + frais. Cliquer pour l\'appliquer.';
            sug.className = `dvl__sug${pn !== null && pn < s * 0.85 ? ' is-low' : ''}`;
          } else if (s !== null) {
            sug.hidden = false;
            sug.textContent = '✓ prix conseillé';
            sug.className = 'dvl__sug is-ok';
          } else if (h > 0 && !(ratesOf(cur).sell > 0)) {
            sug.hidden = false;
            sug.textContent = 'Réglez vos tarifs';
            sug.className = 'dvl__sug is-muted';
          } else sug.hidden = true;
          const c = numOr(l.unit_cost, 0);
          rate.textContent = h > 0 && pn !== null && !Number.isNaN(pn) ? `≈ ${eur0((pn * (1 - Math.min(100, dn) / 100) - c) / h)}/h` : '';
        };
        sug.addEventListener('click', () => {
          const s = dvSuggest(l, ratesOf(cur));
          if (s === null) { if (!hasRates()) { if (leaveEditorSoft()) setTab('pricing'); } return; }
          l.unit_price = dvNumTxt(s);
          pu.value = l.unit_price;
          change();
          upd();
        });
        const lb = (k, el2, opts = {}) => {
          if (el2.type === 'checkbox') el2.checked = !!l[k];
          else el2.value = l[k] === null || l[k] === undefined ? '' : l[k];
          el2.addEventListener(el2.type === 'checkbox' || el2.tagName === 'SELECT' ? 'change' : 'input', () => {
            l[k] = el2.type === 'checkbox' ? el2.checked : el2.value;
            change();
            upd();
            if (opts.redraw) drawLines();
          });
          if (opts.num) {
            el2.addEventListener('blur', () => {
              const v = dvNum(el2.value);
              if (dvIsCalc(el2.value) && v !== null && !Number.isNaN(v)) { el2.value = dvNumTxt(dvR2(v)); l[k] = el2.value; change(); upd(); }
            });
          }
          return el2;
        };
        const numIn = (k, attrs = {}) => lb(k, hx('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', ...attrs }), { num: true });
        const label = lb('label', hx('input', { type: 'text', class: 'dvl__label', placeholder: 'Désignation', maxlength: 300, 'aria-label': 'Désignation' }));
        const discIn = numIn('discount', { placeholder: '0', 'aria-label': 'Remise (%)' });
        giftBtn.addEventListener('click', () => {
          l.discount = numOr(l.discount, 0) >= 100 ? '' : '100';
          discIn.value = l.discount;
          change();
          upd();
        });
        label.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' || e.altKey || !editable) return;
          e.preventDefault();
          cur.lines.splice(i + 1, 0, newItem());
          change();
          drawLines();
          const next = linesBox.children[i + 1];
          if (next) next.querySelector('.dvl__label').focus();
        });
        pu = numIn('unit_price', { 'aria-label': 'Prix unitaire' });
        const row = hx('li', { class: 'dvl', 'data-kind': 'item' },
          hx('button', { class: 'dvl__grip', type: 'button', title: 'Glisser pour déplacer (ou Alt + flèches)', 'aria-label': 'Déplacer', tabindex: '-1' }, '⋮⋮'),
          hx('div', { class: 'dvl__main' },
            label,
            lb('description', hx('textarea', { class: 'dvl__desc', rows: '1', placeholder: 'Détail (facultatif)', maxlength: 2000, 'aria-label': 'Détail' }))),
          hx('label', { class: 'dvl__f dvl__qty' }, hx('span', { text: 'Qté' }), numIn('qty')),
          hx('label', { class: 'dvl__f dvl__unit' }, hx('span', { text: 'Unité' }), lb('unit', hx('input', { type: 'text', list: 'dv-units', maxlength: 30, autocomplete: 'off', placeholder: 'forfait' }))),
          hx('label', { class: 'dvl__f dvl__pu' }, hx('span', { text: 'Prix unit.' }), pu),
          tot,
          hx('div', { class: 'dvl__int', title: 'Pour l\'équipe seulement : jamais montré au client' },
            hx('label', { class: 'dvl__f dvl__hours', title: 'Temps de travail pour une unité, en heures (une journée de tournage : 10 h…)' }, hx('span', { text: 'Temps (h)' }), numIn('hours', { placeholder: '—' })),
            hx('label', { class: 'dvl__f dvl__cost', title: 'Frais réels pour une unité : location, défraiement, sous-traitance, licence…' }, hx('span', { text: 'Frais (€)' }), numIn('unit_cost', { placeholder: '—' })),
            sug, rate),
          hx('div', { class: 'dvl__opts' },
            hx('label', { class: 'dvl__disc' }, 'Remise', discIn, '%'),
            giftBtn,
            hx('label', {}, lb('optional', hx('input', { type: 'checkbox' }), { redraw: true }), ' Option'),
            l.optional ? hx('label', {}, lb('included', hx('input', { type: 'checkbox' })), ' cochée d\'office') : null),
          hx('div', { class: 'dvl__tools' },
            tool('⧉', 'Dupliquer la ligne', () => { cur.lines.splice(i + 1, 0, JSON.parse(JSON.stringify(l))); change(); drawLines(); }),
            tool('↑', 'Monter', () => move(i, i - 1), i === 0),
            tool('↓', 'Descendre', () => move(i, i + 1), i === cur.lines.length - 1),
            tool('×', 'Retirer la ligne', () => { cur.lines.splice(i, 1); if (!cur.lines.length) cur.lines.push(newItem()); change(); drawLines(); })));
        dnd(row, i);
        upd();
        row._upd = upd;
        if (!editable) row.querySelectorAll('input, select, textarea').forEach((x) => { x.disabled = true; });
        return row;
      }
      // Sous-totaux des parties et prix conseillés, à chaque changement
      updLines = () => {
        let sec = null;
        let sub = 0;
        const flush = () => { if (sec) sec.textContent = eur(sub); };
        Array.from(linesBox.children).forEach((row, i) => {
          const l = cur.lines[i];
          if (!l) return;
          if (l.kind === 'section') { flush(); sec = row.querySelector('[data-sec-sub]'); sub = 0; return; }
          if (!dvIsItem(l)) return;
          if (!(l.optional && !l.included)) sub += dvLineNet(l);
        });
        flush();
      };
      // Le détail d'une ligne s'agrandit avec son texte
      const fit = (ta) => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 2}px`; };
      linesBox.addEventListener('input', (e) => { if (e.target.classList.contains('dvl__desc') || e.target.classList.contains('dvn__text')) fit(e.target); });
      function drawLines() {
        put(linesBox, ...cur.lines.map((l, i) => (l.kind === 'section' ? sectionRow(l, i) : l.kind === 'note' ? noteRow(l, i) : itemRow(l, i))));
        updLines();
        requestAnimationFrame(() => $$('.dvl__desc, .dvn__text', linesBox).forEach(fit));
      }
      drawLines();

      // Le catalogue : recherche, rubriques, un clic pour ajouter
      const catSearch = hx('input', { type: 'search', placeholder: 'Chercher dans le catalogue…', 'aria-label': 'Chercher dans le catalogue' });
      const catList = hx('div', { class: 'dvcat__list' });
      const catPanel = hx('div', { class: 'dvcat', hidden: true }, hx('div', { class: 'dvcat__top' }, catSearch,
        hx('button', { class: 'link', type: 'button', onclick: () => toggleCat(false) }, 'Fermer')), catList);
      const addLines = (arr) => {
        if (cur.lines.length === 1 && isBlankLine(cur.lines[0])) cur.lines = [];
        cur.lines.push(...arr);
        change();
        drawLines();
      };
      function drawCat() {
        const s = catSearch.value.trim().toLowerCase();
        const items = D.catalog.filter((c) => c.active && (!s || [c.label, c.description, c.category].join(' ').toLowerCase().includes(s)));
        const groups = new Map();
        items.forEach((c) => { const k = c.category || 'Autres'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); });
        put(catList, ...(items.length ? [...groups].map(([k, arr]) => hx('div', { class: 'dvcat__g' },
          hx('p', { class: 'dvcat__h', text: k }),
          arr.map((c) => {
            const s1 = c.unit_price === null ? dvSuggest({ hours: c.hours, unit_cost: c.unit_cost }, ratesOf(cur)) : null;
            const meta = [c.unit, c.unit_price !== null ? eur(c.unit_price) : s1 !== null ? `≈ ${eur(s1)}` : '', c.hours ? `${dvHours(c.hours)}/${c.unit}` : '', c.optional ? 'option' : ''].filter(Boolean).join(' · ');
            const b = hx('button', { class: 'dvcat__i', type: 'button', title: c.description || '' }, hx('b', { text: c.label }), hx('span', { text: meta }), hx('i', { text: '+' }));
            b.addEventListener('click', () => {
              addLines([tplLine(c, cur)]);
              b.classList.add('is-added');
              setTimeout(() => b.classList.remove('is-added'), 900);
            });
            return b;
          }))) : [hx('p', { class: 'st__empty', text: 'Rien dans le catalogue pour cette recherche.' })]));
      }
      catSearch.addEventListener('input', drawCat);
      catSearch.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleCat(false); });
      const catBtn = hx('button', { class: 'btn btn--ghost', type: 'button', disabled: !editable, 'aria-expanded': 'false', onclick: () => toggleCat(catPanel.hidden) }, 'Catalogue ▾');
      function toggleCat(open) {
        catPanel.hidden = !open;
        catBtn.setAttribute('aria-expanded', String(open));
        if (open) { tplPanel.hidden = true; drawCat(); catSearch.focus(); }
      }
      // Un pack de matériel loué : les éléments cochés, leurs tarifs par jour, le nombre de kits et de jours
      async function addRental() {
        const items = (D.rental || []).filter((x) => x.active);
        if (!items.length) { toast('Ajoutez d\'abord votre matériel à louer (onglet Catalogue).'); return; }
        const r = await ask({
          title: 'Location de matériel',
          text: 'Cochez ce que contient un kit : son prix par jour est la somme des tarifs. Une ligne « kit / jour » est ajoutée au devis, avec le détail.',
          fields: [
            { key: 'name', label: 'Nom du pack', value: 'Pack caméra & optiques', max: 120 },
            { key: 'kits', label: 'Nombre de kits (un par personne sur place)', value: '1', max: 3 },
            { key: 'days', label: 'Nombre de jours', value: '1', max: 4 },
            ...items.map((x) => ({ key: `i_${x.id}`, type: 'checkbox', label: `${x.category ? `${x.category} · ` : ''}${x.label} — ${eur0(x.day_rate)}/jour`, value: true })),
            { key: 'gift', type: 'checkbox', label: 'Offert au client (remise de 100 %)', value: false },
          ],
          ok: 'Ajouter au devis',
        });
        if (!r) return;
        const chosen = items.filter((x) => r[`i_${x.id}`]);
        if (!chosen.length) { toast('Cochez au moins un élément.'); return; }
        const kits = Math.max(1, Math.round(numOr(r.kits, 1)));
        const days = Math.max(0.5, numOr(r.days, 1));
        const rate = dvR2(chosen.reduce((sum, x) => sum + Number(x.day_rate), 0));
        addLines([{
          label: `${r.name || 'Pack matériel'}${kits > 1 ? ` × ${kits}` : ''}`,
          description: `${kits > 1 ? 'Par kit' : 'Comprend'} : ${chosen.map((x) => `${x.label} (${eur0(x.day_rate)}/j)`).join(' · ')}`,
          qty: dvNumTxt(dvR2(kits * days)), unit: 'kit / jour', unit_price: dvNumTxt(rate), unit_cost: '', hours: '',
          discount: r.gift ? '100' : '', optional: false, included: true,
        }]);
        toast(`Pack ajouté : ${eur0(rate)} par kit et par jour.`, true);
      }

      // Les modèles : ajouter leurs lignes au devis
      const tplPanel = hx('div', { class: 'dvcat', hidden: true }, hx('div', { class: 'dvcat__list' }, D.templates.map((t) => {
        const st = tplStats(t);
        return hx('button', { class: 'dvcat__i', type: 'button', onclick: () => {
          const empty = cur.lines.every(isBlankLine);
          if (!empty && !window.confirm(`Ajouter les ${st.n} lignes du modèle « ${t.name} » à la suite du devis ?`)) return;
          const d = t.data || {};
          if (!cur.title && d.title) cur.title = d.title;
          if (!cur.intro && d.intro) cur.intro = d.intro;
          if (!cur.notes && d.notes) cur.notes = d.notes;
          if (!cur.event_note && d.event_note) cur.event_note = d.event_note;
          if (!cur.deliverables && d.deliverables) cur.deliverables = d.deliverables;
          if (!cur.gift_note && d.gift_note) cur.gift_note = d.gift_note;
          if (cur.lines.length === 1 && isBlankLine(cur.lines[0])) cur.lines = [];
          cur.lines.push(...(d.lines || []).map((l) => tplLine(l, cur)));
          change();
          renderEdit();
          toast(`Modèle « ${t.name} » ajouté.`, true);
        } }, hx('b', { text: t.name }), hx('span', { text: [plural(st.n, 'ligne', 'lignes'), st.hours ? dvHours(st.hours) : ''].filter(Boolean).join(' · ') }), hx('i', { text: '+' }));
      })));
      const tplBtn = hx('button', { class: 'btn btn--ghost', type: 'button', disabled: !editable || !D.templates.length, onclick: () => { tplPanel.hidden = !tplPanel.hidden; if (!tplPanel.hidden) catPanel.hidden = true; } }, 'Modèle ▾');
      const linesCard = hx('section', { class: 'dve__card', id: 'dve-lignes' },
        hx('h2', { class: 'st__h', text: 'Lignes' }),
        hx('p', { class: 'st__hint', text: 'Le temps et les frais (en pointillés) restent entre vous : ils donnent le prix conseillé et la rentabilité. « Offrir » met une remise de 100 % : la ligne s\'affiche « Offert » et rejoint l\'encadré « Ce que nous offrons ». Une option est cochée ou non par le client. Entrée dans une désignation : nouvelle ligne ; « 2*450 » dans un nombre : le calcul est fait.' }),
        linesBox,
        hx('div', { class: 'dve__add' },
          hx('button', { class: 'btn btn--ghost', type: 'button', disabled: !editable, onclick: () => {
            cur.lines.push(newItem());
            change();
            drawLines();
            const last = linesBox.lastElementChild && linesBox.lastElementChild.querySelector('.dvl__label');
            if (last) last.focus();
          } }, '+ Ligne'),
          hx('button', { class: 'btn btn--ghost', type: 'button', disabled: !editable, onclick: () => {
            cur.lines.push({ kind: 'section', label: '' });
            change();
            drawLines();
            const last = linesBox.lastElementChild && linesBox.lastElementChild.querySelector('input');
            if (last) last.focus();
          } }, '+ Titre de partie'),
          hx('button', { class: 'btn btn--ghost', type: 'button', disabled: !editable, onclick: () => {
            cur.lines.push({ kind: 'note', label: '' });
            change();
            drawLines();
            const last = linesBox.lastElementChild && linesBox.lastElementChild.querySelector('textarea');
            if (last) last.focus();
          } }, '+ Note'),
          hx('button', { class: 'btn btn--ghost', type: 'button', disabled: !editable, onclick: addRental }, 'Location de matériel…'),
          catBtn, tplBtn),
        catPanel, tplPanel);

      /* --- Conditions --- */
      const vatRate = inp('vat_rate', { inputmode: 'decimal' }, { num: true });
      const vatSel = bind(hx('select', {}, hx('option', { value: 'franchise', text: 'Franchise (pas de TVA)' }), hx('option', { value: 'assujetti', text: 'Assujettie à la TVA' })), 'vat_mode', { onChange: () => { vatRate.disabled = cur.vat_mode !== 'assujetti' || !editable; } });
      vatRate.disabled = cur.vat_mode !== 'assujetti';
      const rounds = bind(hx('input', { type: 'number', min: '0', max: '20' }), 'rounds_allowed', { onChange: () => { cur.rounds_allowed = Number(cur.rounds_allowed) || 0; } });
      const validity = inp('valid_until', { type: 'date' });
      const plusDays = (n) => hx('button', { class: 'chip', type: 'button', disabled: !editable, onclick: () => { cur.valid_until = dvAddDays(dvToday(), n); validity.value = cur.valid_until; change(); } }, `+${n} j`);
      const condCard = hx('section', { class: 'dve__card', id: 'dve-conditions' },
        hx('h2', { class: 'st__h', text: 'Conditions' }),
        hx('div', { class: 'dve__grid dve__grid--3' },
          fld('Remise (%)', inp('discount_pct', { inputmode: 'decimal' }, { num: true })),
          fld('Raison de la remise', inp('discount_label', { maxlength: 120, placeholder: 'Association partenaire' }), 'dve__span2'),
          fld('Acompte à la commande (%)', inp('deposit_pct', { inputmode: 'decimal' }, { num: true })),
          fld('Tours de retours compris', rounds),
          hx('div', { class: 'field' }, hx('span', {}, 'Valable jusqu\'au'), validity, hx('span', { class: 'dve__chips' }, plusDays(15), plusDays(30), plusDays(60))),
          fld('TVA', vatSel),
          fld('Taux de TVA (%)', vatRate),
          hx('label', { class: 'dve__check dve__span3' }, bind(hx('input', { type: 'checkbox' }), 'auto_project'),
            hx('span', { text: 'À l\'acceptation, créer l\'espace client du projet (avec ces tours de retours et l\'email du client)' })),
          fld(hx('span', {}, 'Conditions particulières ', hx('i', { text: '(droits, accès, livraison… un paragraphe par ligne, visibles par le client)' })), area('notes', 3, { maxlength: 4000, placeholder: 'Droits : le festival peut diffuser librement les contenus livrés…\nAccès : l\'organisation fournit des accréditations tous accès…' }), 'dve__span3'),
          fld(hx('span', {}, 'Encadré « Ce que nous offrons » ', hx('i', { text: '(facultatif : votre mot, sous la liste des lignes offertes)' })), area('gift_note', 2, { maxlength: 600, placeholder: 'Nous mettons notre équipement et ces prestations à disposition gratuitement pour soutenir l\'événement.' }), 'dve__span3'),
          fld(hx('span', {}, 'Notes internes ', hx('i', { text: '(jamais montrées au client)' })), area('internal_notes', 2, { maxlength: 4000 }), 'dve__span3 dve__internal')));

      const form = hx('div', { class: 'dve__form' }, clientBox, projectBox, linesCard, condCard);
      if (!editable) form.querySelectorAll('input, select, textarea, .chip').forEach((x) => { if (!x.closest('.dve__internal')) x.disabled = true; });

      /* --- Le panneau de droite --- */
      const side = hx('aside', { class: 'dve__side' });
      const mailsEl = q ? mailsBlock(q) : null;
      refreshSide = () => drawSide(side, mailsEl);
      drawSide(side, mailsEl);

      const nav = hx('nav', { class: 'dve__nav', 'aria-label': 'Parties du devis' },
        [['dve-client', 'Client'], ['dve-projet', 'Projet'], ['dve-lignes', 'Lignes'], ['dve-conditions', 'Conditions']].map(([id, l]) =>
          hx('button', { class: 'chip', type: 'button', onclick: () => document.getElementById(id).scrollIntoView({ behavior: 'smooth', block: 'start' }) }, l)));
      const head = hx('div', { class: 'dve__head' },
        hx('button', { class: 'link', type: 'button', onclick: back }, '← Tous les devis'),
        hx('h2', { class: 'dve__title' }, cur.number || 'Nouveau devis', ' ', hx('span', { class: 'pcard__status', 'data-tone': stTone, text: stLabel })),
        !editable ? hx('p', { class: 'dve__lock', text: cur.status === 'cancelled' || cur.status === 'refused' ? 'Ce devis est clos : rouvrez-le pour le modifier.' : 'Ce devis est accepté : il ne change plus (seules les notes internes restent modifiables).' }) : null,
        editable && ['sent', 'viewed'].includes(cur.status) ? hx('p', { class: 'dve__lock is-warn', text: 'Le client voit déjà ce devis : vos changements apparaîtront au même lien (nouvelle révision) dès que vous enregistrez. Pensez à le lui renvoyer.' }) : null,
        nav);

      put(pane, unitList(), head, hx('div', { class: `dve${editable ? '' : ' is-locked'}` }, form, side));
      markSaveState();
    }

    // Quitter la fiche pour un autre onglet (depuis un bouton de la fiche)
    function leaveEditorSoft() {
      return leaveEditor();
    }

    function drawSide(side, mailsEl) {
      const q = cur.id ? byId(cur.id) : null;
      const editable = DV_EDITABLE.includes(cur.status);
      const t = dvTotals(cur.lines, cur);
      const ttc = cur.vat_mode === 'assujetti';
      const rows = [];
      if (t.offered) { rows.push(['Valeur totale', eur(t.gross)]); rows.push(['Offert', `−${eur(t.offered)}`, 'is-gift']); }
      if (t.discount) { if (!t.offered) rows.push(['Sous-total', eur(t.subtotal)]); rows.push([`Remise ${dvPct(numOr(cur.discount_pct, 0))}`, `−${eur(t.discount)}`]); }
      if (ttc) { rows.push(['Total HT', eur(t.net)]); rows.push([`TVA ${dvPct(numOr(cur.vat_rate, 0))}`, eur(t.vat)]); }
      rows.push([ttc ? 'Net à payer TTC' : 'Net à payer', eur(t.total), 'is-total']);
      if (t.deposit) rows.push([`Acompte ${dvPct(numOr(cur.deposit_pct, 0))}`, eur(t.deposit), 'is-soft']);
      if (t.options_left) rows.push(['Options non cochées', `+${eur(t.options_left)}`, 'is-soft']);
      const totals = hx('table', { class: 'dve__sum' }, hx('tbody', {}, rows.map(([a, b, c]) => hx('tr', { class: c || '' }, hx('td', { text: a }), hx('td', { text: b })))));

      const btn = (txt, fn, cls = 'btn btn--ghost', dis = false) => hx('button', { class: cls, type: 'button', disabled: dis, onclick: fn }, txt);
      // Peu de boutons en vue (ce qu'on fait maintenant) ; le reste dans « Autres actions »
      const acts = [];
      const more = [];
      const st = cur.status;
      if (!cur.id) acts.push(btn('Créer le devis', () => save(), 'btn btn--rec'));
      else if (editable && st !== 'draft') acts.push(btn('Enregistrer', () => save(), dirty ? 'btn btn--rec' : 'btn', !dirty));
      else if (!editable && dirty) acts.push(btn('Enregistrer les notes internes', () => save(), 'btn btn--rec'));
      if (DV_EDITABLE.includes(st)) {
        if (st !== 'expired' && cur.id) {
          acts.push(btn(st === 'draft' ? 'Envoyer au client' : 'Renvoyer le mail', sendQuote, st === 'draft' ? 'btn btn--rec' : 'btn btn--ghost'));
          more.push(btn('Copier le lien du devis', copyLink));
        }
        acts.push(btn('Aperçu en direct ↗', preview));
        if (cur.id) more.push(btn('Marquer accepté…', markAccepted));
      }
      if (q && ['sent', 'viewed', 'accepted', 'invoiced', 'paid', 'refused', 'expired'].includes(st)) more.push(btn('Page du client ↗', () => window.open(`../devis/?t=${q.public_token}&equipe`, '_blank', 'noopener')));
      if (q) more.push(btn('Dupliquer', duplicate));
      more.push(btn('Enregistrer comme modèle…', saveAsTemplate));
      if (st === 'accepted' && q && !invOf(q.id).some((i) => i.kind !== 'avoir' && !i.cancelled_at)) more.push(btn('Revenir sur l\'accord…', () => setStatus('unaccept')));
      if (['refused', 'cancelled', 'expired'].includes(st) && q) acts.push(btn('Rouvrir en brouillon', () => setStatus('reopen')));
      if (q && ['draft', 'sent', 'viewed', 'expired', 'accepted'].includes(st) && !(st === 'draft' && !q.sent_at)) more.push(btn('Annuler le devis…', () => setStatus('cancel'), 'btn btn--ghost dv__danger'));
      if (q && st === 'draft' && !q.sent_at) more.push(btn('Supprimer le brouillon…', () => setStatus('delete'), 'btn btn--ghost dv__danger'));
      const moreBox = more.length ? hx('details', { class: 'dve__more', open: moreOpen, ontoggle: (e) => { moreOpen = e.target.open; } },
        hx('summary', { text: 'Autres actions' }), hx('div', { class: 'dve__acts' }, more)) : null;

      const blocks = [
        hx('div', { class: 'dve__box' }, totals, hx('p', { class: 'pf__state', 'data-dv-dirty': '' }), hx('div', { class: 'dve__acts' }, acts), moreBox),
        profitBlock(t, editable),
      ];
      const ex = exchangesBlock(q);
      if (ex) blocks.push(ex);
      if (q && ['accepted', 'invoiced', 'paid'].includes(st)) blocks.push(projectBlock(q), invoicesBlock(q));
      if (q) blocks.push(followBlock(q), mailsEl);
      put(side, ...blocks);
      markSaveState();
    }

    // La rentabilité : coût de revient, marge, ce que le devis paie de l'heure, prix conseillé (équipe seulement)
    function profitBlock(t, editable) {
      const r = ratesOf(cur);
      const box = hx('div', { class: 'dve__box dvp' }, hx('h3', { class: 'st__h', text: 'Rentabilité · équipe seulement' }));
      let advised = 0;
      let hasAdv = false;
      for (const l of cur.lines) {
        if (l.kind === 'section' || (l.optional && !l.included)) continue;
        const qn = numOr(l.qty, 1);
        const s = dvSuggest(l, r);
        if (s !== null) { advised += qn * s; hasAdv = true; } else advised += qn * numOr(l.unit_price, 0);
      }
      advised = dvR2(advised);
      if (t.hours === null && t.cost === null) {
        box.append(hx('p', { class: 'dve__p', text: 'Indiquez le temps passé et les frais réels de chaque ligne (champs en pointillés) : vous verrez ce que ce devis vous paie de l\'heure, et le prix conseillé.' }));
      } else {
        const rows = [];
        if (t.hours !== null) rows.push(['Temps estimé', dvHours(t.hours)]);
        if (t.cost !== null) rows.push(['Coût de revient', eur(t.cost), [t.cost_time !== null ? `temps ${eur0(t.cost_time)}` : '', t.cost_direct !== null ? `frais ${eur0(t.cost_direct)}` : ''].filter(Boolean).join(' + ')]);
        if (t.margin !== null) rows.push(['Marge', eur(t.margin), t.net ? `${Math.round((t.margin / t.net) * 100)} % du ${cur.vat_mode === 'assujetti' ? 'HT' : 'total'}` : '']);
        box.append(hx('dl', { class: 'dvp__dl' }, rows.map(([a, b, c]) => [hx('dt', { text: a }), hx('dd', {}, hx('b', { text: b }), c ? hx('small', { text: c }) : null)])));
        if (t.hour_rate !== null) {
          const tone = r.cost !== null && t.hour_rate < r.cost ? 'bad' : r.sell !== null && t.hour_rate < r.sell * 0.98 ? 'mid' : r.sell !== null ? 'good' : '';
          box.append(hx('div', { class: `dvp__rate is-${tone || 'none'}` },
            hx('span', { text: 'Ce devis vous paie' }), hx('b', { text: `${eur0(t.hour_rate)}/h` }),
            hx('small', { text: [r.sell !== null ? `objectif ${eur0(r.sell)}/h` : '', r.cost !== null ? `coût ${eur0(r.cost)}/h` : ''].filter(Boolean).join(' · ') || 'réglez vos tarifs pour comparer' })));
        }
        // Jauge : le prix du devis face au coût de revient et au prix conseillé
        if (t.cost !== null || hasAdv) {
          const max = Math.max(t.net, advised, t.cost || 0, 1) * 1.1;
          const pos = (x) => `${Math.max(0, Math.min(100, (x / max) * 100))}%`;
          const fill = hx('span', { class: 'dvp__fill' });
          fill.style.width = pos(t.net);
          const marks = [];
          if (t.cost !== null) { const m = hx('span', { class: 'dvp__mark is-cost', title: `Coût de revient ${eur(t.cost)}` }, hx('i', { text: 'coût' })); m.style.left = pos(t.cost); marks.push(m); }
          if (hasAdv) { const m = hx('span', { class: 'dvp__mark is-adv', title: `Prix conseillé ${eur(advised)}` }, hx('i', { text: 'conseillé' })); m.style.left = pos(advised); marks.push(m); }
          box.append(hx('div', { class: `dvp__gauge${t.cost !== null && t.net < t.cost ? ' is-bad' : hasAdv && t.net < advised * 0.98 ? ' is-mid' : ''}` }, fill, marks));
        }
      }
      if (hasAdv && Math.abs(advised - t.subtotal) > 0.5) {
        box.append(hx('p', { class: 'dve__p dvp__adv' }, 'Prix conseillé : ', hx('b', { text: eur(advised) }), cur.vat_mode === 'assujetti' ? ' HT' : '', ` (vous êtes à ${eur(t.subtotal)}).`));
        if (editable) box.append(hx('button', { class: 'btn', type: 'button', onclick: () => applySuggestions(true) }, 'Appliquer les prix conseillés'));
      }
      // Les taux du devis
      const rateIn = (k, label) => {
        const e = hx('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: dvNumTxt(cur[k]), 'aria-label': label, disabled: !editable, placeholder: '—' });
        e.addEventListener('change', () => { const v = dvNum(e.value); cur[k] = v === null || Number.isNaN(v) ? '' : dvNumTxt(dvR2(v)); change(); });
        return e;
      };
      const pCost = pr().cost_hour;
      const pSell = pr().sell_hour;
      const differs = (pCost !== null && pCost !== undefined && numOr(cur.cost_rate, null) !== Number(pCost)) || (pSell !== null && pSell !== undefined && numOr(cur.sell_rate, null) !== Number(pSell));
      const ratesNote = !hasRates() ? hx('p', { class: 'dve__small' }, 'Pas encore de tarifs. ', hx('button', { class: 'link', type: 'button', onclick: () => { if (leaveEditorSoft()) setTab('pricing'); } }, 'Régler mes tarifs →'))
        : differs && editable ? hx('p', { class: 'dve__small' }, `Tarifs actuels : ${eur0(pCost)} et ${eur0(pSell)}/h. `, hx('button', { class: 'link', type: 'button', onclick: () => { cur.cost_rate = dvNumTxt(pCost); cur.sell_rate = dvNumTxt(pSell); change(); renderEdit(); } }, 'Les reprendre')) : null;
      box.append(hx('div', { class: 'dvp__rates' },
        hx('label', {}, hx('span', { text: 'Coût d\'une heure' }), rateIn('cost_rate', 'Coût d\'une heure (€)'), hx('i', { text: '€/h' })),
        hx('label', {}, hx('span', { text: 'Taux de vente' }), rateIn('sell_rate', 'Taux de vente (€ par heure)'), hx('i', { text: '€/h' }))));
      if (ratesNote) box.append(ratesNote);
      return box;
    }

    function applySuggestions(all) {
      const r = ratesOf(cur);
      let n = 0;
      cur.lines.forEach((l) => {
        if (l.kind === 'section') return;
        const s = dvSuggest(l, r);
        if (s === null) return;
        const p = dvNum(l.unit_price);
        if (all || p === null || p === 0) { if (p !== s) n += 1; l.unit_price = dvNumTxt(s); }
      });
      if (!n) { toast('Les prix sont déjà les prix conseillés.'); return; }
      change();
      renderEdit();
      toast(`${plural(n, 'prix mis à jour', 'prix mis à jour')}.`, true);
    }

    function exchangesBlock(q) {
      const msgs = cur.messages || [];
      const canRemind = q && ['sent', 'viewed'].includes(cur.status) && q.client.email;
      if (!msgs.length && !canRemind) return null;
      return hx('div', { class: 'dve__box' }, hx('h3', { class: 'st__h', text: 'Échanges' }),
        msgs.length ? hx('ol', { class: 'dvm' }, msgs.slice().reverse().map((m) => hx('li', { class: m.from === 'client' ? 'is-client' : '' },
          hx('span', { class: 'dvm__who', text: `${m.from === 'client' ? 'Demande du client' : `Relance${m.by ? ` par ${m.by}` : ''}`} · ${dvWhen(m.at)}` }),
          hx('p', { class: 'dvm__text', text: m.text })))) : hx('p', { class: 'dve__p', text: 'Pas encore d\'échange sur ce devis.' }),
        canRemind ? hx('div', { class: 'dve__acts' }, hx('button', { class: 'btn btn--ghost', type: 'button', onclick: remind }, 'Relancer le client…')) : null,
        q && q.reminded_at ? hx('p', { class: 'dve__small', text: `Dernière relance : ${dvWhen(q.reminded_at)}` }) : null);
    }

    function projectBlock(q) {
      const code = q.project_code;
      return hx('div', { class: 'dve__box' },
        hx('h3', { class: 'st__h', text: 'Espace client du projet' }),
        q.project_id
          ? hx('div', {},
            hx('p', { class: 'dve__p' }, 'Créé à l\'acceptation, avec ', plural(q.rounds_allowed, 'tour', 'tours'), ' de retours.'),
            code ? hx('p', { class: 'dve__code' }, hx('span', { text: 'Code du projet' }), hx('b', { text: code }),
              hx('button', { class: 'link', type: 'button', onclick: () => navigator.clipboard.writeText(code).then(() => toast('Code copié.', true)) }, 'Copier')) : null,
            hx('p', { class: 'dve__p dve__small', text: 'À transmettre au client vous-mêmes : il ne part jamais par mail. Si vous changez le code dans les réglages du projet, c\'est le nouveau qui compte.' }),
            hx('a', { class: 'btn btn--ghost', href: `?p=${q.project_id}` }, 'Ouvrir le projet →'))
          : hx('p', { class: 'dve__p', text: q.auto_project ? 'Pas créé (souci à l\'acceptation) : créez-le depuis la page des projets.' : 'Pas d\'espace client demandé pour ce devis.' }));
    }

    function invoicesBlock(q) {
      const inv = invOf(q.id);
      const active = inv.filter((i) => i.kind !== 'avoir' && !i.cancelled_at);
      const hasDeposit = active.some((i) => i.kind === 'acompte');
      const hasFinal = active.some((i) => i.kind === 'solde' || i.kind === 'totale');
      const t = q.totals;
      const depositLeft = active.filter((i) => i.kind === 'acompte').reduce((s, i) => s + Number(i.total), 0);
      const buttons = [];
      if (!hasDeposit && !hasFinal && Number(t.deposit) > 0) buttons.push(hx('button', { class: 'btn', type: 'button', onclick: () => makeInvoice(q, 'acompte', t.deposit) }, `Facture d'acompte · ${eur(t.deposit)}`));
      if (!hasFinal) buttons.push(hx('button', { class: hasDeposit || !Number(t.deposit) ? 'btn' : 'btn btn--ghost', type: 'button', onclick: () => makeInvoice(q, 'final', dvR2(t.total - depositLeft)) }, hasDeposit ? `Facture de solde · ${eur(dvR2(t.total - depositLeft))}` : `Facture unique · ${eur(t.total)}`));
      return hx('div', { class: 'dve__box' },
        hx('h3', { class: 'st__h', text: 'Factures' }),
        inv.length ? hx('ul', { class: 'dvi' }, inv.map((i) => {
          const state = i.kind === 'avoir' ? `annule ${(i.snapshot && i.snapshot.refers_to_number) || ''}`
            : i.cancelled_at ? 'annulée par un avoir' : i.paid_at ? `payée le ${dvDate(i.paid_at)}${i.pay_method ? ` (${i.pay_method})` : ''}` : lateInv(i) ? `en retard (échue le ${dvDate(i.due)})` : `à payer avant le ${dvDate(i.due)}`;
          const a = (txt, fn) => hx('button', { class: 'link', type: 'button', onclick: fn }, txt);
          return hx('li', { class: `${i.cancelled_at ? 'is-off' : ''}${lateInv(i) ? ' is-late' : ''}` },
            hx('span', { class: 'dvi__n' }, hx('b', { text: `${DV_KIND[i.kind]} ${i.number}` }), hx('span', { text: `${dvDate(i.issued_at)} · ${state}` })),
            hx('span', { class: 'dvi__amount', text: eur(i.total) }),
            hx('span', { class: 'dvi__acts' },
              a('Voir', () => window.open(`../devis/?t=${q.public_token}&f=${encodeURIComponent(i.number)}&equipe`, '_blank', 'noopener')),
              q.client.email ? a('Renvoyer', () => act('Envoi', () => api.rpc('invoice_send', { p_id: i.id }), 'Mail de la facture envoyé.').then(refreshAll)) : null,
              i.kind !== 'avoir' && !i.cancelled_at && !i.paid_at ? a('Payée…', () => markPaid(i)) : null,
              i.kind !== 'avoir' && i.paid_at ? a('Pas payée', () => act('Mise à jour', () => api.rpc('invoice_set_paid', { p_id: i.id, p_paid: false }), 'Paiement retiré.').then(refreshAll)) : null,
              i.kind !== 'avoir' && !i.cancelled_at ? a('Annuler…', () => cancelInvoice(i)) : null));
        })) : hx('p', { class: 'dve__p', text: 'Pas encore de facture.' }),
        buttons.length ? hx('div', { class: 'dve__acts' }, buttons) : null,
        hx('p', { class: 'dve__p dve__small', text: 'Une facture ne se modifie ni ne se supprime : en cas d\'erreur, on l\'annule par un avoir, puis on en refait une.' }));
    }

    function followBlock(q) {
      const ev = [['Créé', `${dvWhen(q.created_at)}${q.created_by ? ` par ${q.created_by}` : ''}`]];
      if (q.sent_at) ev.push(['Envoyé', dvWhen(q.sent_at)]);
      if (q.first_viewed_at) ev.push(['Ouvert', `${plural(q.view_count, 'fois', 'fois')} · dernière le ${dvWhen(q.last_viewed_at)}`]);
      else if (q.sent_at) ev.push(['Ouvert', 'pas encore']);
      if (q.revision) ev.push(['Révision', String(q.revision)]);
      if (q.accepted_at) {
        const m = q.accepted_meta || {};
        ev.push(['Accepté', `${dvWhen(q.accepted_at)} par ${q.accepted_name}${q.accepted_via === 'équipe' ? ` (enregistré par ${m.by || 'l\'équipe'})` : ' (en ligne)'}`]);
        if (m.ip) ev.push(['Preuve', `adresse ${m.ip}${m.agent ? ` · ${m.agent.slice(0, 60)}` : ''}`]);
      }
      if (q.refused_at) ev.push(['Refusé', `${dvWhen(q.refused_at)}${q.refused_reason ? ` · « ${q.refused_reason} »` : ''}`]);
      return hx('div', { class: 'dve__box' }, hx('h3', { class: 'st__h', text: 'Suivi' }),
        hx('dl', { class: 'dve__dl' }, ev.map(([a, b]) => [hx('dt', { text: a }), hx('dd', { text: b })])));
    }

    function mailsBlock(q) {
      const box = hx('ul', { class: 'mlog dve__mlog' }, hx('li', {}, hx('span', { class: 'mlog__what', text: 'Chargement…' })));
      api.rpc('mail_log_recent', { p: q.id }).then((rows) => {
        if (!rows || !rows.length) { put(box, hx('li', {}, hx('span', { class: 'mlog__what', text: 'Aucun mail pour ce devis.' }))); return; }
        put(box, ...rows.map((m) => hx('li', {},
          hx('span', { class: 'mlog__at', text: `${day(m.sent_at)} ${hour(m.sent_at)}` }),
          m.can_resend ? hx('button', { class: 'link', type: 'button', onclick: () => act('Envoi', () => api.rpc('resend_mail', { p_id: m.id }), 'Mail renvoyé.').then(refreshAll) }, 'Renvoyer') : hx('span'),
          hx('span', { class: 'mlog__what', text: `${m.subject} → ${(m.recipients || []).join(', ')} · ${m.status}` }))));
      }).catch(() => put(box, hx('li', {}, hx('span', { class: 'mlog__what', text: 'Journal indisponible.' }))));
      return hx('div', { class: 'dve__box' }, hx('h3', { class: 'st__h', text: 'Mails' }), box);
    }

    async function refreshAll() {
      try { await reload(); } catch (e) { toast(fr(e)); return; }
      if (cur && cur.id) {
        const q = byId(cur.id);
        if (!q) { dirty = false; back(); return; }
        if (!dirty) cur = fromRow(q);
        else { cur.status = q.status; cur.messages = q.messages || []; }
        renderEdit();
      }
    }

    /* ---------- Les actions de la fiche ---------- */
    async function sendQuote() {
      const err = check();
      if (err) { toast(err); return; }
      if (!String(cur.client.email || '').trim()) { toast('Ajoutez l\'email du client pour lui envoyer le devis (ou utilisez « Copier le lien »).'); return; }
      const t = dvTotals(cur.lines, cur);
      const empty = cur.lines.filter((l) => l.kind !== 'section' && String(l.label || '').trim() && !numOr(l.unit_price, 0));
      const ok = await ask({
        title: cur.status === 'draft' ? 'Envoyer le devis' : 'Renvoyer le devis',
        text: `Un mail part à ${cur.client.email.trim()} avec le lien du devis (${eur(t.total)}). Il pourra le lire, choisir les options et donner son accord en ligne.${empty.length ? ` Attention : ${plural(empty.length, 'ligne est', 'lignes sont')} à 0 € (${empty.map((l) => l.label).slice(0, 3).join(', ')}).` : ''}`,
        ok: 'Envoyer',
      });
      if (!ok || !(await ensureSaved())) return;
      if (await act('Envoi', () => api.rpc('quote_send', { p_id: cur.id }), 'Devis envoyé au client.')) await refreshAll();
    }

    async function copyLink() {
      if (!(await ensureSaved())) return;
      const link = await act('Lien', () => api.rpc('quote_mark_sent', { p_id: cur.id }));
      if (!link || link === true) return;
      try { await navigator.clipboard.writeText(link); toast('Lien copié : collez-le au client (mail, WhatsApp…). Le devis est marqué « envoyé ».', true); } catch (e) { window.prompt('Lien du devis :', link); }
      await refreshAll();
    }

    async function markAccepted() {
      const opts = cur.lines.filter((l) => l.kind !== 'section' && l.optional && l.included).map((l) => l.label);
      const r = await ask({
        title: 'Marquer accepté',
        text: `Pour un accord donné hors du lien (devis signé sur papier, mail…). Options retenues : celles cochées d'office${opts.length ? ` (${opts.join(', ')})` : ' (aucune)'}. ${cur.auto_project ? 'L\'espace client du projet est créé.' : ''} Aucun mail ne part.`,
        fields: [{ key: 'name', label: 'Qui a donné son accord (et comment)', value: cur.client.name ? `${cur.client.name}, devis signé` : '' }],
        ok: 'Marquer accepté',
      });
      if (!r || !(await ensureSaved())) return;
      if (await act('Accord', () => api.rpc('quote_mark_accepted', { p_id: cur.id, p_name: r.name }), 'Devis marqué accepté.')) await refreshAll();
    }

    async function remind() {
      const first = String(cur.client.name || '').trim().split(/\s+/)[0] || '';
      const r = await ask({
        title: 'Relancer le client',
        text: `Le mail part à ${cur.client.email}, avec le lien du devis. Il est noté dans les échanges.`,
        fields: [{
          key: 'text', type: 'textarea', rows: 9, max: 3000, label: 'Votre message',
          value: `Bonjour${first ? ` ${first}` : ''},\n\nJe me permets de revenir vers vous au sujet de notre devis${cur.title ? ` pour « ${cur.title} »` : ''}. Avez-vous pu le regarder ?\n\nNous restons disponibles pour en parler, ou pour l'ajuster à votre budget.\n\nBelle journée,\n${me.name || 'L\'équipe'} · BORDZZ.`,
        }],
        ok: 'Envoyer la relance',
      });
      if (!r) return;
      if (r.text.length < 3) { toast('Écrivez le message de relance.'); return; }
      if (!(await ensureSaved())) return;
      if (await act('Relance', () => api.rpc('quote_remind', { p_id: cur.id, p_text: r.text }), 'Relance envoyée.')) await refreshAll();
    }

    async function saveAsTemplate() {
      const r = await ask({
        title: 'Enregistrer comme modèle',
        text: 'Le modèle garde les lignes (avec leur temps et leurs frais), les titres de partie, l\'introduction et les remarques. Jamais le client.',
        fields: [
          { key: 'name', label: 'Nom du modèle', value: cur.title || '', max: 120 },
          { key: 'description', label: 'En une phrase', type: 'textarea', rows: 2, max: 500 },
          { key: 'prices', type: 'checkbox', label: 'Garder les prix (sinon, ils seront recalculés avec les tarifs à chaque devis)', value: false },
        ],
        ok: 'Créer le modèle',
      });
      if (!r) return;
      if (!r.name) { toast('Donnez un nom au modèle.'); return; }
      const p = payload();
      const data = {
        title: p.title, intro: p.intro, notes: p.notes, rounds_allowed: Number(p.rounds_allowed) || 0, deposit_pct: p.deposit_pct === '' ? undefined : p.deposit_pct,
        event_note: p.event_note, deliverables: p.deliverables, gift_note: p.gift_note,
        lines: p.lines.map((l) => (!dvIsItem(l) ? l : { ...l, unit_price: r.prices ? l.unit_price : undefined, included: l.optional ? l.included : undefined })),
      };
      const sort = D.templates.reduce((m, x) => Math.max(m, Number(x.sort) || 0), 0) + 10;
      if (await act('Modèle', () => api.insert('quote_templates', { name: r.name, description: r.description, data, sort }), `Modèle « ${r.name} » créé : il apparaît dans « Nouveau devis ».`)) await reload();
    }

    async function duplicate() {
      if (savingP) await savingP;
      if (dirty && !window.confirm('Des changements ne sont pas enregistrés : la copie part de la version enregistrée. Continuer ?')) return;
      const id = await act('Copie', () => api.rpc('quote_duplicate', { p_id: cur.id }), 'Copie créée : nouveau numéro, nouveau lien, en brouillon.');
      if (!id || id === true) return;
      await reload();
      dirty = false;
      openQuote(id);
    }

    async function setStatus(action) {
      const TXT = {
        cancel: ['Annuler le devis', 'Le lien du client ne montrera plus ce devis. Vous pourrez le rouvrir plus tard.', 'Annuler le devis'],
        reopen: ['Rouvrir le devis', 'Il repasse en brouillon, modifiable. Le client le reverra quand vous le renverrez.', 'Rouvrir'],
        delete: ['Supprimer le brouillon', 'Il n\'a jamais été envoyé : il disparaît pour de bon.', 'Supprimer'],
        unaccept: ['Revenir sur l\'accord', 'Le devis redevient « en attente » et modifiable. L\'espace client du projet déjà créé est gardé (et réutilisé s\'il est de nouveau accepté).', 'Revenir sur l\'accord'],
      }[action];
      const ok = await ask({ title: TXT[0], text: TXT[1], ok: TXT[2], danger: action !== 'reopen' });
      if (!ok) return;
      if (!(await act('Mise à jour', () => api.rpc('quote_set_status', { p_id: cur.id, p_action: action }), action === 'delete' ? 'Brouillon supprimé.' : 'C\'est fait.'))) return;
      dirty = false;
      if (action === 'delete') { await reload(); cur = null; history.pushState(null, '', '?devis'); setTab('quotes', { push: false }); return; }
      await refreshAll();
    }

    async function makeInvoice(q, kind, amount) {
      const label = kind === 'acompte' ? 'la facture d\'acompte' : 'la facture finale';
      const r = await ask({
        title: kind === 'acompte' ? 'Facture d\'acompte' : 'Facture finale',
        text: `Crée ${label} de ${eur(amount)}, avec le numéro suivant. Elle ne pourra plus être modifiée (seulement annulée par un avoir).`,
        fields: q.client.email ? [{ key: 'send', type: 'checkbox', label: `L'envoyer par mail à ${q.client.email}`, value: true }] : [],
        ok: 'Créer la facture',
      });
      if (!r) return;
      const res = await act('Facture', () => api.rpc('invoice_create', { p_quote: q.id, p_kind: kind, p_send: !!r.send }));
      if (res && res !== true) { toast(`Facture ${res.number} créée${r.send ? ' et envoyée' : ''}.`, true); await refreshAll(); }
    }

    async function markPaid(i) {
      const r = await ask({
        title: `${DV_KIND[i.kind]} ${i.number} payée`,
        text: `${eur(i.total)} reçus.`,
        fields: [
          { key: 'date', type: 'date', label: 'Date du paiement', value: dvToday() },
          { key: 'method', type: 'select', label: 'Moyen de paiement', options: [['virement', 'Virement'], ['chèque', 'Chèque'], ['espèces', 'Espèces'], ['carte', 'Carte'], ['autre', 'Autre']] },
        ],
        ok: 'Marquer payée',
      });
      if (!r) return;
      if (await act('Paiement', () => api.rpc('invoice_set_paid', { p_id: i.id, p_paid: true, p_method: r.method, p_date: r.date || null }), 'Paiement enregistré.')) await refreshAll();
    }

    async function cancelInvoice(i) {
      const r = await ask({
        title: `Annuler ${i.number}`,
        text: `Crée un avoir de ${eur(-i.total)} qui annule cette facture (elle reste dans les comptes, barrée). Vous pourrez ensuite en refaire une.`,
        fields: [{ key: 'reason', type: 'textarea', label: 'Raison (écrite sur l\'avoir)', max: 500 }],
        ok: 'Créer l\'avoir',
        danger: true,
      });
      if (!r) return;
      if (r.reason.length < 3) { toast('Indiquez la raison de l\'annulation.'); return; }
      const res = await act('Avoir', () => api.rpc('invoice_cancel', { p_id: i.id, p_reason: r.reason }));
      if (res && res !== true) { toast(`Avoir ${res.number} créé.`, true); await refreshAll(); }
    }

    /* ======================================================================
       TARIFS : ce que coûte une heure de travail, et le taux à vendre
       ====================================================================== */
    function renderPricing() {
      const pane = panes.pricing;
      const m = prModel(pr().model);
      if (!pr().model || !Object.keys(pr().model).length) {
        // Première fois : on reprend le délai, l'acompte… rien d'autre
        m.hours_day = dvNumTxt(pr().hours_day || 7);
      }
      let dirtyP = false;
      const saveBtn = hx('button', { class: 'btn btn--rec', type: 'button', disabled: true }, 'Enregistrer mes tarifs');
      const res = hx('div', { class: 'prc__res-in' });
      const touched = () => { dirtyP = true; saveBtn.disabled = false; drawRes(); };
      const num = (obj, k, attrs = {}) => {
        const e = hx('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: obj[k] ?? '', ...attrs });
        const mark = () => e.classList.toggle('is-bad', Number.isNaN(dvNum(e.value)));
        mark();
        e.addEventListener('input', () => { obj[k] = e.value; mark(); touched(); });
        e.addEventListener('blur', () => { const v = dvNum(e.value); if (dvIsCalc(e.value) && v !== null && !Number.isNaN(v)) { e.value = dvNumTxt(dvR2(v)); obj[k] = e.value; touched(); } });
        return e;
      };
      const txt = (obj, k, attrs = {}) => {
        const e = hx('input', { type: 'text', autocomplete: 'off', value: obj[k] ?? '', ...attrs });
        e.addEventListener('input', () => { obj[k] = e.value; touched(); });
        return e;
      };
      const sub = (el) => hx('p', { class: 'prc__sub' }, el);
      const subs = {};
      const fixedBox = hx('div', { class: 'prc__rows' });
      let fixedEq = [];
      let gearEq = [];
      const drawFixed = () => put(fixedBox, ...m.fixed.map((r, i) => {
        const per = hx('select', { 'aria-label': 'Par' }, hx('option', { value: 'mois', text: 'par mois' }), hx('option', { value: 'an', text: 'par an' }));
        per.value = r.per === 'mois' ? 'mois' : 'an';
        per.addEventListener('change', () => { r.per = per.value; touched(); });
        const eq = hx('span', { class: 'prc__eq' });
        fixedEq[i] = eq;
        return hx('div', { class: 'prc__row' }, txt(r, 'label', { 'aria-label': 'Charge', maxlength: 120 }), num(r, 'amount', { placeholder: '0', 'aria-label': 'Montant' }), hx('i', { text: '€' }), per, eq,
          hx('button', { class: 'dvl__tool', type: 'button', title: 'Retirer', 'aria-label': 'Retirer', onclick: () => { m.fixed.splice(i, 1); fixedEq = []; drawFixed(); touched(); } }, '×'));
      }));
      drawFixed();
      const gearBox = hx('div', { class: 'prc__rows' });
      const drawGear = () => put(gearBox, ...m.gear.map((r, i) => {
        const eq = hx('span', { class: 'prc__eq' });
        gearEq[i] = eq;
        return hx('div', { class: 'prc__row prc__row--gear' },
          txt(r, 'label', { 'aria-label': 'Matériel', maxlength: 120 }),
          num(r, 'price', { placeholder: '0', 'aria-label': 'Prix d\'achat' }), hx('i', { text: '€ sur' }),
          num(r, 'years', { 'aria-label': 'Durée de vie (ans)' }), hx('i', { text: 'ans' }), eq,
          hx('button', { class: 'dvl__tool', type: 'button', title: 'Retirer', 'aria-label': 'Retirer', onclick: () => { m.gear.splice(i, 1); gearEq = []; drawGear(); touched(); } }, '×'));
      }));
      drawGear();
      const field = (label, input, hint) => hx('label', { class: 'field prc__f' }, hx('span', {}, label, hint ? hx('i', { text: ` ${hint}` }) : null), input);
      const roundSel = hx('select', {}, [['1', 'à l\'euro près'], ['5', 'à 5 € près'], ['10', 'à 10 € près'], ['50', 'à 50 € près']].map(([v, l]) => hx('option', { value: v, text: l })));
      roundSel.value = String(m.round_to || '5');
      roundSel.addEventListener('change', () => { m.round_to = roundSel.value; touched(); });

      subs.fixed = hx('span');
      subs.gear = hx('span');
      subs.pay = hx('span');
      subs.hours = hx('span');
      const form = hx('div', { class: 'prc__form' },
        hx('section', { class: 'dve__card' }, hx('h2', { class: 'st__h', text: '1. Les charges de l\'année' }),
          hx('p', { class: 'st__hint', text: 'Tout ce que l\'association paie, qu\'il y ait des tournages ou non. Un montant au mois est compté douze fois.' }),
          fixedBox,
          hx('button', { class: 'link', type: 'button', onclick: () => { m.fixed.push({ label: '', amount: '', per: 'mois' }); drawFixed(); touched(); } }, '+ Ajouter une charge'),
          sub([subs.fixed])),
        hx('section', { class: 'dve__card' }, hx('h2', { class: 'st__h', text: '2. Le matériel' }),
          hx('p', { class: 'st__hint', text: 'Ce que vous avez acheté (ou allez acheter), divisé par le nombre d\'années où il servira : c\'est ce qu\'il faut mettre de côté chaque année pour le remplacer.' }),
          gearBox,
          hx('button', { class: 'link', type: 'button', onclick: () => { m.gear.push({ label: '', price: '', years: '4' }); drawGear(); touched(); } }, '+ Ajouter du matériel'),
          sub([subs.gear])),
        hx('section', { class: 'dve__card' }, hx('h2', { class: 'st__h', text: '3. Ce que vous voulez gagner' }),
          hx('p', { class: 'st__hint', text: 'Ce que vous voulez vous verser (salaire, défraiement…). Le montant est par personne : il est multiplié par le nombre de personnes et de mois. Laissez vide si personne n\'est payé : le taux couvrira alors les charges et le matériel.' }),
          hx('div', { class: 'dve__grid dve__grid--4' },
            field('Personnes', num(m, 'people')),
            field('Par personne et par mois', num(m, 'pay_month', { placeholder: '0' }), '(€)'),
            field('Mois par an', num(m, 'pay_months')),
            field('Charges sociales', num(m, 'social_pct'), '(% ; 0 si pas salarié)')),
          sub([subs.pay])),
        hx('section', { class: 'dve__card' }, hx('h2', { class: 'st__h', text: '4. Le temps vendu' }),
          hx('p', { class: 'st__hint', text: 'On ne vend pas toutes ses heures : préparation des devis, admin, prospection, formation, projets perso… La part vendue est souvent autour de la moitié.' }),
          hx('div', { class: 'dve__grid dve__grid--3' },
            field('Jours de travail par an et par personne', num(m, 'days_year')),
            field('Heures par jour', num(m, 'hours_day')),
            field('Part du temps vendue aux clients', num(m, 'billable_pct'), '(%)')),
          sub([subs.hours])),
        hx('section', { class: 'dve__card' }, hx('h2', { class: 'st__h', text: '5. Marge, frais et arrondis' }),
          hx('div', { class: 'dve__grid dve__grid--4' },
            field('Marge (réserve, projets, imprévus)', num(m, 'margin_pct'), '(%)'),
            field('Majoration des frais refacturés', num(m, 'frais_markup'), '(%)'),
            field('Arrondir les prix conseillés', roundSel),
            field('Taux de vente choisi', num(m, 'sell_override', { placeholder: 'le taux conseillé' }), '(€/h, facultatif)'))));

      const sim = { days: '', touched: false };
      function drawRes() {
        const c = prCompute(m);
        const nn = (x) => numOr(x, 0);
        const fr0 = (x) => Number(x || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
        // Chaque ligne : ce qu'elle compte sur un an
        m.fixed.forEach((r, i) => { if (fixedEq[i]) fixedEq[i].textContent = nn(r.amount) ? `= ${eur0(nn(r.amount) * (r.per === 'mois' ? 12 : 1))}/an` : ''; });
        m.gear.forEach((r, i) => { if (gearEq[i]) gearEq[i].textContent = nn(r.price) && nn(r.years) > 0 ? `= ${eur0(nn(r.price) / nn(r.years))}/an` : ''; });
        // Les sous-totaux, avec le calcul écrit en entier
        put(subs.fixed, 'Charges fixes : ', hx('b', { text: eur0(c.fixed) }), ' par an', c.fixed ? ` (${eur0(c.fixed / 12)} par mois)` : '');
        put(subs.gear, 'Matériel à remplacer : ', hx('b', { text: eur0(c.gear) }), ' par an');
        put(subs.pay, `${fr0(nn(m.people))} personne${nn(m.people) > 1 ? 's' : ''} × ${eur0(nn(m.pay_month))} × ${fr0(nn(m.pay_months))} mois`,
          nn(m.social_pct) ? ` + ${dvPct(nn(m.social_pct))} de charges sociales` : '', ' = ', hx('b', { text: eur0(c.pay) }), ' par an');
        put(subs.hours, `${fr0(nn(m.people))} personne${nn(m.people) > 1 ? 's' : ''} × ${fr0(nn(m.days_year))} jours × ${dvHours(c.hd)} × ${dvPct(nn(m.billable_pct))} vendus = `,
          hx('b', { text: `${Math.round(c.hours).toLocaleString('fr-FR')} h` }), ` par an : ≈ ${dvHours(c.weekly)} par personne et par semaine, soit ≈ ${fr0(Math.round(c.hours / 12 / c.hd))} jours de ${dvHours(c.hd)} vendus chaque mois par toute l'équipe`);
        const share = (x) => (c.total ? `${(x / c.total) * 100}%` : '0%');
        const bar = hx('div', { class: 'prc__bar' },
          ...[['fixed', c.fixed], ['gear', c.gear], ['pay', c.pay]].map(([k, v]) => { const s = hx('span', { class: `is-${k}` }); s.style.width = share(v); return s; }));
        const planDays = c.hours > 0 && c.hd > 0 ? c.hours / 12 / c.hd : 0;
        if (!sim.touched) sim.days = planDays ? String(Math.round(planDays)) : '';
        const simIn = hx('input', { type: 'text', inputmode: 'decimal', value: sim.days, 'aria-label': 'Jours de travail vendus par mois, pour toute l\'équipe' });
        const simOut = hx('div', { class: 'prc__simout' });
        const drawSim = () => {
          const d = numOr(sim.days, 0);
          const day = c.sell * c.hd;
          const ca = d * day;
          const left = ca - c.total / 12;
          const hourCost = d > 0 ? c.total / (d * c.hd * 12) : null;
          put(simOut,
            hx('p', {}, 'Chiffre d\'affaires ', hx('b', { text: eur0(ca) }), ` (${fr0(d)} × ${eur0(day)})`, ' − à couvrir ', hx('b', { text: eur0(c.total / 12) }), ' = ',
              hx('b', { class: left < 0 ? 'is-neg' : 'is-pos', text: `${left > 0 ? '+' : ''}${eur0(left)}` }), ' par mois', c.pay ? ', rémunération déjà payée.' : '.'),
            hourCost !== null ? hx('p', {}, 'À ce rythme, une heure vous coûte ', hx('b', { class: hourCost > c.sell ? 'is-neg' : 'is-pos', text: eur(hourCost) }),
              hourCost > c.sell
                ? ` : plus que votre taux de ${eur0(c.sell)}/h. Il faut vendre plus de jours, ou monter le taux à ${eur0(Math.ceil(hourCost))}/h au moins.`
                : ` : votre taux de ${eur0(c.sell)}/h couvre tout.`) : null);
        };
        simIn.addEventListener('input', () => { sim.days = simIn.value; sim.touched = true; drawSim(); });
        drawSim();
        const big = (l, v, s, cls = '') => hx('div', { class: `prc__big ${cls}` }, hx('span', { text: l }), hx('b', { text: v }), s ? hx('small', { text: s }) : null);
        put(res,
          prWarn(m),
          c.hours > 0 && c.total > 0 ? null : hx('p', { class: 'dve__p', text: 'Remplissez au moins les charges ou la rémunération, et le temps vendu : le calcul se fait en direct.' }),
          big('Une heure vous coûte', `${eur(c.cost)}`, c.hours > 0 ? `${eur0(c.total)} à couvrir ÷ ${Math.round(c.hours).toLocaleString('fr-FR')} h vendues. En dessous, vous perdez de l'argent.` : 'coût de revient : en dessous, vous perdez de l\'argent'),
          big('Taux horaire conseillé', `${eur0(c.advised)}/h`, `coût + ${dvPct(numOr(m.margin_pct, 0))} de marge`, 'is-main'),
          numOr(m.sell_override, 0) > 0 ? big('Taux choisi pour les devis', `${eur0(c.sell)}/h`, c.sell < c.cost ? 'attention : sous le coût de revient' : '', c.sell < c.cost ? 'is-bad' : '') : null,
          hx('div', { class: 'prc__pair' },
            big('Journée', eur0(c.sell * c.hd), `une personne, ${dvHours(c.hd)}`),
            big('Demi-journée', eur0((c.sell * c.hd) / 2))),
          hx('p', { class: 'prc__h', text: 'À couvrir sur un an' }),
          hx('dl', { class: 'dvp__dl' },
            hx('dt', { text: 'Charges fixes' }), hx('dd', {}, hx('b', { text: eur0(c.fixed) })),
            hx('dt', { text: 'Matériel à remplacer' }), hx('dd', {}, hx('b', { text: eur0(c.gear) })),
            hx('dt', { text: 'Rémunération' }), hx('dd', {}, hx('b', { text: eur0(c.pay) })),
            hx('dt', { class: 'prc__tot', text: 'Total' }), hx('dd', { class: 'prc__tot' }, hx('b', { text: eur0(c.total) }), hx('small', { text: `${eur0(c.total / 12)} par mois` })),
            hx('dt', { text: 'Chiffre d\'affaires à viser' }), hx('dd', {}, hx('b', { text: eur0(c.target) }), hx('small', { text: `${eur0(c.target / 12)} par mois` })),
            hx('dt', { text: 'Avec votre plan' }), hx('dd', {}, hx('b', { text: eur0(c.hours * c.sell) }),
              hx('small', { text: `${Math.round(c.hours).toLocaleString('fr-FR')} h vendues × ${eur0(c.sell)}/h, soit ${c.hours * c.sell - c.total >= 0 ? '+' : ''}${eur0(c.hours * c.sell - c.total)} par rapport à ce qu'il faut couvrir` })),
            hx('dt', { text: 'Point mort' }), hx('dd', {}, hx('b', { text: c.breakeven !== null ? `${(Math.ceil(c.breakeven * 2) / 2).toLocaleString('fr-FR')} jours de travail par mois` : '—' }),
              c.breakeven !== null ? hx('small', { text: `pour toute l'équipe${nn(m.people) > 1 ? ` (≈ ${(Math.ceil((c.breakeven / nn(m.people)) * 2) / 2).toLocaleString('fr-FR')} par personne)` : ''}, à ${eur0(c.sell * c.hd)} la journée` }) : null)),
          bar,
          hx('p', { class: 'prc__legend' }, hx('span', { class: 'is-fixed' }, 'charges fixes'), hx('span', { class: 'is-gear' }, 'matériel'), hx('span', { class: 'is-pay' }, 'rémunération')),
          hx('div', { class: 'prc__sim' },
            hx('label', {}, 'Si l\'équipe vend ', simIn, ' jours de travail par mois :'),
            hx('p', { class: 'prc__simhint', text: `Un jour = une personne pendant ${dvHours(c.hd)} : un tournage à deux compte 2 jours. Votre plan (bloc 4) : ≈ ${fr0(Math.round(planDays))} jours par mois.` }),
            simOut));
      }
      drawRes();
      saveBtn.addEventListener('click', async () => {
        const c = prCompute(m);
        if (!(c.hours > 0 && c.total > 0) && !(numOr(m.sell_override, 0) > 0)) { toast('Remplissez les charges ou la rémunération, et le temps vendu.'); return; }
        const patch = {
          model: m, cost_hour: dvR2(c.cost), sell_hour: dvR2(c.sell), hours_day: Math.min(24, Math.max(1, dvR2(c.hd))),
          frais_markup: Math.min(500, Math.max(0, numOr(m.frais_markup, 0))), round_to: [1, 5, 10, 50].includes(Number(m.round_to)) ? Number(m.round_to) : 5,
          updated_at: new Date().toISOString(),
        };
        if (await act('Enregistrement', () => api.update('pricing', 1, patch), 'Tarifs enregistrés : les nouveaux devis les utilisent. Les devis déjà faits gardent leurs taux.')) {
          dirtyP = false;
          await reload();
          renderPricing();
        }
      });
      put(pane,
        hx('div', { class: 'dve__head' },
          hx('h2', { class: 'dve__title', text: 'Vos tarifs' }),
          hx('p', { class: 'st__hint', text: 'Pour l\'équipe seulement. On additionne ce que coûte l\'association sur un an, puis on le divise par les heures réellement vendues : c\'est ce que coûte une heure de travail. Avec une marge, ça donne le taux à vendre. Les devis s\'en servent pour proposer des prix conseillés.' })),
        hx('div', { class: 'prc' }, form, hx('aside', { class: 'prc__res' }, hx('div', { class: 'dve__box' }, res, hx('div', { class: 'dve__acts' }, saveBtn),
          pr().updated_at && pr().sell_hour ? hx('p', { class: 'dve__small', text: `Tarifs enregistrés : ${eur0(pr().cost_hour)} de coût, ${eur0(pr().sell_hour)}/h de vente (le ${dvDate(pr().updated_at)}).` }) : null))));
    }

    /* ======================================================================
       CLIENTS
       ====================================================================== */
    async function editClient(c) {
      const r = await ask({
        title: c ? 'Modifier le client' : 'Nouveau client',
        fields: [
          { key: 'org', label: 'Structure', value: c ? c.org : '' }, { key: 'name', label: 'Contact', value: c ? c.name : '' },
          { key: 'email', label: 'Email', type: 'email', value: c ? c.email : '' }, { key: 'phone', label: 'Téléphone', value: c ? c.phone : '', max: 40 },
          { key: 'address', label: 'Adresse', type: 'textarea', value: c ? c.address : '', max: 500 }, { key: 'siren', label: 'SIREN', value: c ? c.siren : '', max: 20 },
          { key: 'is_pro', label: 'Professionnel (entreprise, association, collectivité)', type: 'checkbox', value: c ? c.is_pro : true },
          { key: 'notes', label: 'Notes internes', type: 'textarea', value: c ? c.notes : '', max: 4000 },
        ],
        ok: 'Enregistrer',
      });
      if (!r) return;
      if (!r.org && !r.name) { toast('Indiquez au moins la structure ou le contact.'); return; }
      if (r.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email)) { toast('Email invalide.'); return; }
      r.email = r.email.toLowerCase();
      if (await act('Enregistrement', () => (c ? api.update('clients', c.id, r) : api.insert('clients', r)), 'Client enregistré.')) { await reload(); renderClients(); }
    }

    function renderClients() {
      const pane = panes.clients;
      const stats = (c) => {
        const qs = D.quotes.filter((q) => q.client_id === c.id);
        const signed = qs.filter((q) => ['accepted', 'invoiced', 'paid'].includes(q.status)).reduce((s, q) => s + Number(q.totals.total || 0), 0);
        return `${plural(qs.length, 'devis', 'devis')}${signed ? ` · ${eur(signed)} signés` : ''}`;
      };
      put(pane,
        hx('div', { class: 'dv__bar' }, hx('p', { class: 'st__state', text: plural(D.clients.length, 'client', 'clients') }),
          hx('button', { class: 'btn btn--rec', type: 'button', onclick: () => editClient(null) }, 'Nouveau client')),
        D.clients.length ? hx('ol', { class: 'dv__list' }, D.clients.slice().sort((a, b) => who(a).localeCompare(who(b), 'fr')).map((c) => hx('li', { class: 'dvc' },
          hx('span', { class: 'dvq__main' }, hx('span', { class: 'dvq__client', text: c.org && c.name ? c.name : (c.is_pro ? 'Pro' : 'Particulier') }), hx('span', { class: 'dvq__title', text: who(c) })),
          hx('span', { class: 'dvc__info', text: [c.email, c.phone].filter(Boolean).join(' · ') || '—' }),
          hx('span', { class: 'dvc__info', text: stats(c) }),
          hx('span', { class: 'dvc__acts' },
            hx('button', { class: 'link', type: 'button', onclick: () => { const b = blank(); b.client_id = c.id; b.client = { org: c.org, name: c.name, email: c.email, phone: c.phone, address: c.address, siren: c.siren, is_pro: c.is_pro }; b.save_client = false; startNew(b); } }, 'Nouveau devis'),
            hx('button', { class: 'link', type: 'button', onclick: () => editClient(c) }, 'Modifier'),
            hx('button', { class: 'link', type: 'button', onclick: async () => {
              if (!window.confirm(`Retirer ${who(c)} du carnet ? Ses devis gardent leur copie des informations.`)) return;
              if (await act('Suppression', () => api.remove('clients', c.id), 'Client retiré du carnet.')) { await reload(); renderClients(); }
            } }, 'Retirer'))))) : hx('p', { class: 'empty empty--hub', text: 'Le carnet est vide : un client y est rangé dès son premier devis.' }));
    }

    /* ======================================================================
       CATALOGUE ET MODÈLES
       ====================================================================== */
    function renderCatalog() {
      const pane = panes.catalog;
      const items = D.catalog.slice();
      const cats = [...new Set(items.map((c) => c.category).filter(Boolean))];
      const datalist = hx('datalist', { id: 'dv-cats' }, cats.map((c) => hx('option', { value: c })));
      const r = { sell: Number(pr().sell_hour) || null, markup: Number(pr().frais_markup || 0), roundTo: Number(pr().round_to || 5) };
      const row = (c, i) => {
        const v = { ...c, unit_price: dvNumTxt(c.unit_price ?? ''), unit_cost: dvNumTxt(c.unit_cost ?? ''), hours: dvNumTxt(c.hours ?? '') };
        const saveBtn = hx('button', { class: 'btn', type: 'button', disabled: true }, 'Enregistrer');
        const sugg = hx('span', { class: 'dvk__sug' });
        const updSug = () => { const s = dvSuggest(v, r); sugg.textContent = s !== null ? `conseillé ${eur(s)}` : ''; };
        const f = (k, el2) => {
          if (el2.type === 'checkbox') el2.checked = !!v[k]; else el2.value = v[k] ?? '';
          el2.addEventListener(el2.type === 'checkbox' || el2.tagName === 'SELECT' ? 'change' : 'input', () => { v[k] = el2.type === 'checkbox' ? el2.checked : el2.value; saveBtn.disabled = false; li.classList.add('is-dirty'); updSug(); });
          return el2;
        };
        saveBtn.addEventListener('click', async () => {
          const up = dvNum(v.unit_price);
          const uc = dvNum(v.unit_cost);
          const hr = dvNum(v.hours);
          if ([up, uc, hr].some((x) => Number.isNaN(x))) { toast('Prix, frais ou temps illisible.'); return; }
          if (!String(v.label).trim()) { toast('La ligne type a besoin d\'un nom.'); return; }
          const patch = { label: v.label.trim(), description: v.description, category: String(v.category || '').trim().slice(0, 60), unit: String(v.unit || '').trim().slice(0, 30) || 'forfait', unit_price: up, unit_cost: uc, hours: hr, optional: v.optional, active: v.active };
          if (await act('Enregistrement', () => api.update('catalog_items', c.id, patch), 'Ligne type enregistrée.')) { await reload(); renderCatalog(); }
        });
        const move = async (d) => {
          const o = items[i + d];
          if (!o) return;
          const a = Number(c.sort) || i * 10;
          const b = Number(o.sort) || (i + d) * 10;
          if (await act('Ordre', async () => { await api.update('catalog_items', c.id, { sort: a === b ? b + d : b }); await api.update('catalog_items', o.id, { sort: a }); })) { await reload(); renderCatalog(); }
        };
        const li = hx('li', { class: `dvk${c.active ? '' : ' is-off'}` },
          hx('div', { class: 'dvl__main' },
            f('label', hx('input', { type: 'text', class: 'dvl__label', maxlength: 300, 'aria-label': 'Nom' })),
            f('description', hx('textarea', { class: 'dvl__desc', rows: '1', maxlength: 2000, placeholder: 'Détail', 'aria-label': 'Détail' }))),
          hx('label', { class: 'dvl__f dvk__cat' }, hx('span', { text: 'Rubrique' }), f('category', hx('input', { type: 'text', list: 'dv-cats', maxlength: 60, placeholder: 'Tournage…' }))),
          hx('label', { class: 'dvl__f dvl__unit' }, hx('span', { text: 'Unité' }), f('unit', hx('input', { type: 'text', list: 'dv-units', maxlength: 30, autocomplete: 'off' }))),
          hx('label', { class: 'dvl__f dvl__pu' }, hx('span', { text: 'Prix fixe' }), f('unit_price', hx('input', { type: 'text', inputmode: 'decimal', placeholder: '—' }))),
          hx('label', { class: 'dvl__f dvl__hours' }, hx('span', { text: 'Temps (h)' }), f('hours', hx('input', { type: 'text', inputmode: 'decimal', placeholder: '—' }))),
          hx('label', { class: 'dvl__f dvl__cost' }, hx('span', { text: 'Frais (€)' }), f('unit_cost', hx('input', { type: 'text', inputmode: 'decimal', placeholder: '—' }))),
          hx('div', { class: 'dvl__opts' },
            hx('label', {}, f('optional', hx('input', { type: 'checkbox' })), ' Option'),
            hx('label', {}, f('active', hx('input', { type: 'checkbox' })), ' Proposée'),
            sugg),
          hx('div', { class: 'dvl__tools' },
            hx('button', { class: 'dvl__tool', type: 'button', title: 'Monter', 'aria-label': 'Monter', disabled: i === 0, onclick: () => move(-1) }, '↑'),
            hx('button', { class: 'dvl__tool', type: 'button', title: 'Descendre', 'aria-label': 'Descendre', disabled: i === items.length - 1, onclick: () => move(1) }, '↓'),
            hx('button', { class: 'dvl__tool', type: 'button', title: 'Supprimer', 'aria-label': 'Supprimer', onclick: async () => {
              if (!window.confirm(`Supprimer « ${c.label} » du catalogue ? Les devis déjà faits ne changent pas.`)) return;
              if (await act('Suppression', () => api.remove('catalog_items', c.id), 'Ligne type supprimée.')) { await reload(); renderCatalog(); }
            } }, '×')),
          saveBtn);
        updSug();
        return li;
      };
      const tplRow = (t) => {
        const st = tplStats(t);
        return hx('li', { class: 'dvc' },
          hx('span', { class: 'dvq__main' }, hx('span', { class: 'dvq__client', text: [plural(st.n, 'ligne', 'lignes'), st.hours ? `${dvHours(st.hours)} estimées` : '', st.priced ? `≈ ${eur0(st.total)}` : ''].filter(Boolean).join(' · ') }), hx('span', { class: 'dvq__title', text: t.name })),
          hx('span', { class: 'dvc__info dvc__wide', text: t.description || '—' }),
          hx('span', { class: 'dvc__acts' },
            hx('button', { class: 'link', type: 'button', onclick: () => startNew(fromTemplate(t), { fromTpl: true }) }, 'Nouveau devis'),
            hx('button', { class: 'link', type: 'button', onclick: async () => {
              const r2 = await ask({ title: 'Renommer le modèle', fields: [{ key: 'name', label: 'Nom', value: t.name, max: 120 }, { key: 'description', label: 'En une phrase', type: 'textarea', rows: 2, value: t.description, max: 500 }], ok: 'Enregistrer' });
              if (!r2 || !r2.name) return;
              if (await act('Enregistrement', () => api.update('quote_templates', t.id, { name: r2.name, description: r2.description }), 'Modèle renommé.')) { await reload(); renderCatalog(); }
            } }, 'Renommer'),
            hx('button', { class: 'link', type: 'button', onclick: async () => {
              if (!window.confirm(`Supprimer le modèle « ${t.name} » ? Les devis déjà faits ne changent pas.`)) return;
              if (await act('Suppression', () => api.remove('quote_templates', t.id), 'Modèle supprimé.')) { await reload(); renderCatalog(); }
            } }, 'Supprimer')));
      };
      // Le matériel à louer : un tarif par jour pour chaque élément
      const rentals = (D.rental || []).slice();
      const rentRow = (x) => {
        const v = { ...x, day_rate: dvNumTxt(x.day_rate) };
        const saveBtn = hx('button', { class: 'btn', type: 'button', disabled: true }, 'Enregistrer');
        const f = (k, el2) => {
          if (el2.type === 'checkbox') el2.checked = !!v[k]; else el2.value = v[k] ?? '';
          el2.addEventListener(el2.type === 'checkbox' ? 'change' : 'input', () => { v[k] = el2.type === 'checkbox' ? el2.checked : el2.value; saveBtn.disabled = false; li.classList.add('is-dirty'); });
          return el2;
        };
        saveBtn.addEventListener('click', async () => {
          const rate = dvNum(v.day_rate);
          if (rate === null || Number.isNaN(rate) || rate < 0) { toast('Tarif par jour illisible.'); return; }
          if (!String(v.label).trim()) { toast('Donnez un nom au matériel.'); return; }
          if (await act('Enregistrement', () => api.update('rental_items', x.id, { label: v.label.trim(), category: String(v.category || '').trim().slice(0, 60), day_rate: rate, active: v.active }), 'Matériel enregistré.')) { await reload(); renderCatalog(); }
        });
        const li = hx('li', { class: `dvr${x.active ? '' : ' is-off'}` },
          f('label', hx('input', { type: 'text', class: 'dvl__label', maxlength: 200, 'aria-label': 'Matériel' })),
          hx('label', { class: 'dvl__f' }, hx('span', { text: 'Rubrique' }), f('category', hx('input', { type: 'text', list: 'dv-rcats', maxlength: 60, placeholder: 'Caméras…' }))),
          hx('label', { class: 'dvl__f dvl__pu' }, hx('span', { text: '€ / jour' }), f('day_rate', hx('input', { type: 'text', inputmode: 'decimal' }))),
          hx('label', { class: 'dvr__on' }, f('active', hx('input', { type: 'checkbox' })), ' Proposé'),
          hx('button', { class: 'dvl__tool', type: 'button', title: 'Supprimer', 'aria-label': 'Supprimer', onclick: async () => {
            if (!window.confirm(`Supprimer « ${x.label} » ? Les devis déjà faits ne changent pas.`)) return;
            if (await act('Suppression', () => api.remove('rental_items', x.id), 'Matériel supprimé.')) { await reload(); renderCatalog(); }
          } }, '×'),
          saveBtn);
        return li;
      };
      const rentTotal = rentals.filter((x) => x.active).reduce((sum, x) => sum + Number(x.day_rate), 0);
      put(pane,
        datalist, unitList(), hx('datalist', { id: 'dv-rcats' }, [...new Set(rentals.map((x) => x.category).filter(Boolean))].map((c) => hx('option', { value: c }))),
        hx('div', { class: 'dv__bar' },
          hx('p', { class: 'st__hint dv__hint', text: 'Les lignes types qu\'on ajoute en un clic dans un devis. Laissez le prix vide : il sera calculé avec vos tarifs à partir du temps et des frais (« conseillé »). Mettez un prix fixe seulement pour ce qui ne dépend pas du temps. « Proposée » décochée : la ligne n\'apparaît plus.' }),
          hx('button', { class: 'btn btn--rec', type: 'button', onclick: async () => {
            const sort = items.reduce((m, x) => Math.max(m, Number(x.sort) || 0), 0) + 10;
            if (await act('Ajout', () => api.insert('catalog_items', { label: 'Nouvelle ligne', unit: 'forfait', sort }), 'Ligne ajoutée en bas du catalogue.')) { await reload(); renderCatalog(); const l = $$('.dvk .dvl__label', pane).pop(); if (l) { l.focus(); l.select(); } }
          } }, 'Ajouter une ligne type')),
        hx('ol', { class: 'dvl__list' }, items.map(row)),
        hx('h2', { class: 'st__h dv__h2', text: 'Matériel à louer' }),
        hx('div', { class: 'dv__bar' },
          hx('p', { class: 'st__hint dv__hint', text: `Le tarif de location par jour de chaque élément. Dans un devis, « Location de matériel… » compose un pack : son prix par jour est la somme des éléments cochés${rentals.length ? ` (tout le matériel proposé : ${eur0(rentTotal)} par jour)` : ''}.` }),
          hx('button', { class: 'btn', type: 'button', onclick: async () => {
            const sort = rentals.reduce((m, x) => Math.max(m, Number(x.sort) || 0), 0) + 10;
            if (await act('Ajout', () => api.insert('rental_items', { label: 'Nouveau matériel', day_rate: 0, sort }), 'Matériel ajouté en bas de la liste.')) { await reload(); renderCatalog(); const l = $$('.dvr .dvl__label', pane).pop(); if (l) { l.focus(); l.select(); } }
          } }, 'Ajouter du matériel')),
        rentals.length ? hx('ol', { class: 'dvl__list' }, rentals.map(rentRow)) : hx('p', { class: 'empty empty--hub', text: 'Pas encore de matériel.' }),
        hx('h2', { class: 'st__h dv__h2', text: 'Modèles de devis' }),
        hx('p', { class: 'st__hint', text: 'Un modèle remplit un devis d\'un coup : titres de partie, lignes avec leur temps, introduction. Pour en créer un, partez d\'un devis et choisissez « Enregistrer comme modèle ».' }),
        D.templates.length ? hx('ol', { class: 'dv__list' }, D.templates.map(tplRow)) : hx('p', { class: 'empty empty--hub', text: 'Pas de modèle.' }));
    }

    /* ======================================================================
       RÉGLAGES (mentions de l'association, valeurs par défaut)
       ====================================================================== */
    function renderSettings() {
      const pane = panes.settings;
      const o = { ...(D.org || {}) };
      const saveBtn = hx('button', { class: 'btn btn--rec', type: 'button', disabled: true }, 'Enregistrer les réglages');
      const f = (k, label, attrs = {}, cls = '') => {
        const tag = attrs.rows ? 'textarea' : attrs.options ? 'select' : 'input';
        const e = tag === 'select' ? hx('select', {}, attrs.options.map(([v, l]) => hx('option', { value: v, text: l }))) : hx(tag, { type: 'text', autocomplete: 'off', ...attrs, options: null });
        e.value = o[k] === null || o[k] === undefined ? '' : (typeof o[k] === 'number' ? dvNumTxt(o[k]) : o[k]);
        e.addEventListener(tag === 'select' ? 'change' : 'input', () => { o[k] = e.value; saveBtn.disabled = false; });
        return fld(label, e, cls);
      };
      saveBtn.addEventListener('click', async () => {
        const nums = ['vat_rate', 'deposit_pct', 'validity_days', 'payment_days'];
        const patch = {};
        for (const k of ['name', 'legal_form', 'address', 'siret', 'rna', 'ape', 'email', 'phone', 'website', 'vat_mode', 'vat_number', 'vat_mention', 'iban', 'bic', 'terms', 'quote_prefix']) patch[k] = String(o[k] ?? '').trim();
        patch.quote_prefix = patch.quote_prefix.toUpperCase() || 'D';
        if (!/^[A-Z]{1,6}$/.test(patch.quote_prefix)) { toast('Le préfixe des devis : de 1 à 6 lettres, par exemple DEV.'); return; }
        for (const k of nums) {
          const n = dvNum(o[k]);
          if (n === null || Number.isNaN(n)) { toast('Un nombre des réglages est illisible.'); return; }
          patch[k] = n;
        }
        patch.iban = patch.iban.toUpperCase().replace(/\s+/g, ' ');
        patch.updated_at = new Date().toISOString();
        if (!patch.name) { toast('Le nom de l\'association est obligatoire.'); return; }
        if (await act('Enregistrement', () => api.update('org_settings', 1, patch), 'Réglages enregistrés : ils valent pour les prochains devis et factures.')) { await reload(); renderSettings(); }
      });
      put(pane,
        hx('section', { class: 'dve__card' }, hx('h2', { class: 'st__h', text: 'L\'association (en-tête et pied des documents)' }),
          hx('div', { class: 'dve__grid' },
            f('name', 'Nom'), f('legal_form', 'Forme'), f('address', 'Adresse', {}, 'dve__wide'),
            f('siret', 'SIRET'), f('rna', 'RNA'), f('ape', 'Code APE'), f('email', 'Email'), f('phone', 'Téléphone'), f('website', 'Site'))),
        hx('section', { class: 'dve__card' }, hx('h2', { class: 'st__h', text: 'TVA' }),
          hx('div', { class: 'dve__grid' },
            f('vat_mode', 'Régime par défaut', { options: [['franchise', 'Franchise (pas de TVA)'], ['assujetti', 'Assujettie à la TVA']] }),
            f('vat_rate', 'Taux par défaut (%)', { inputmode: 'decimal' }),
            f('vat_mention', 'Mention en franchise', {}, 'dve__wide'),
            f('vat_number', 'N° de TVA intracommunautaire (si assujettie)'))),
        hx('section', { class: 'dve__card' }, hx('h2', { class: 'st__h', text: 'Paiement' }),
          hx('p', { class: 'st__hint', text: 'L\'IBAN apparaît sur les devis et les factures, et dans le mail de chaque facture.' }),
          hx('div', { class: 'dve__grid' },
            f('iban', 'IBAN', { placeholder: 'FR76 …' }, 'dve__wide'), f('bic', 'BIC'),
            f('deposit_pct', 'Acompte par défaut (%)', { inputmode: 'decimal' }),
            f('validity_days', 'Validité d\'un devis (jours)', { inputmode: 'numeric' }),
            f('payment_days', 'Délai de paiement des factures (jours, 60 au plus)', { inputmode: 'numeric' }))),
        hx('section', { class: 'dve__card' }, hx('h2', { class: 'st__h', text: 'Conditions générales (bas de chaque devis)' }),
          f('terms', 'Texte', { rows: '7', maxlength: '6000' }, 'dve__wide')),
        numCard(f),
        hx('div', { class: 'dv__bar' }, hx('p', { class: 'st__hint dv__hint', text: 'Un devis accepté et une facture gardent les mentions du moment où ils ont été faits.' }), saveBtn));
    }

    // La numérotation : le préfixe des devis, et reprendre une suite commencée ailleurs (devis ou factures déjà émis)
    function numCard(f) {
      const box = hx('div', { class: 'dve__grid' }, hx('p', { class: 'dve__p', text: 'Chargement…' }));
      const card = hx('section', { class: 'dve__card' }, hx('h2', { class: 'st__h', text: 'Numérotation' }),
        hx('p', { class: 'st__hint', text: 'Le préfixe des devis s\'applique aux prochains devis (DEV-2026-005…). Vous avez déjà émis des devis ou des factures en dehors de l\'espace ? Indiquez le prochain numéro pour continuer la suite. On ne revient jamais en arrière : pour les factures, la loi impose une suite sans trou.' }),
        hx('div', { class: 'dve__grid' }, f('quote_prefix', 'Préfixe des devis (lettres)', { maxlength: '6', placeholder: 'D' })),
        box);
      api.rpc('doc_numbers').then((n) => {
        const setter = (kind, label, cur, code) => {
          const input = hx('input', { type: 'text', inputmode: 'numeric', value: String(cur), 'aria-label': label });
          const btn = hx('button', { class: 'btn btn--ghost', type: 'button', onclick: async () => {
            const v = Math.round(numOr(input.value, 0));
            if (v <= 0) { toast('Numéro invalide.'); return; }
            if (v === cur) { toast('C\'est déjà le prochain numéro.'); return; }
            if (!window.confirm(`Le prochain ${kind === 'quote' ? 'devis' : 'facture'} portera le numéro ${code}-${n.year}-${String(v).padStart(3, '0')}. Les numéros d'avant ne pourront plus servir. Continuer ?`)) return;
            if (await act('Numérotation', () => api.rpc('doc_number_set', { p_kind: kind, p_next: v }), 'Numérotation mise à jour.')) renderSettings();
          } }, 'Appliquer');
          return hx('div', { class: 'field' }, hx('span', {}, label), hx('div', { class: 'dvnum' }, hx('span', { class: 'dvnum__pre', text: `${code}-${n.year}-` }), input, btn));
        };
        put(box,
          setter('quote', 'Prochain numéro de devis', n.next_quote, n.quote_prefix),
          setter('invoice', 'Prochain numéro de facture', n.next_invoice, 'F'));
      }).catch((e) => put(box, hx('p', { class: 'dve__p', text: fr(e) })));
      return card;
    }

    /* ---------- Démarrage ---------- */
    stateEl.textContent = 'Chargement…';
    try {
      await reload();
    } catch (e) {
      stateEl.textContent = '';
      panes.quotes.replaceChildren(hx('p', { class: 'empty empty--hub', text: fr(e) }));
      return;
    }
    stateEl.textContent = '';
    const onglet = params.get('onglet');
    if (firstId === 'nouveau') setTab('new', { push: false });
    else if (firstId && byId(firstId)) { cur = fromRow(byId(firstId)); setTab('edit', { push: false }); renderEdit(); }
    else setTab(['clients', 'catalog', 'pricing', 'settings'].includes(onglet) ? onglet : 'quotes', { push: false });
  }

  /* ======================================================================
     BILAN D'ACTIVITÉ (équipe) : pour l'assemblée générale et les demandes de
     subvention. Tout est calculé ici à partir des devis, factures et projets ;
     la base garde seulement les prestations ajoutées à la main (faites avant
     l'outil, ou en dehors), les textes du bilan, et donne les visites du site.
     ====================================================================== */
  function blLive(sb) {
    const q = async (p) => { const { data, error } = await p; if (error) throw error; return data; };
    const missing = (e) => /schema cache|does not exist|could not find/i.test(String((e && (e.message || e.details)) || ''));
    return {
      async load() {
        const [quotes, invoices, clients, projects, org] = await Promise.all([
          q(sb.from('quotes').select('id,number,status,client_id,client,title,event_date,event_end,event_place,totals,sent_at,accepted_at,created_at')),
          q(sb.from('invoices').select('id,quote_id,kind,net,issued_at,paid_at,cancelled_at')),
          q(sb.from('clients').select('id,org,name,is_pro,created_at')),
          q(sb.from('projects').select('id,title,client_name,created_at,approved_at,delivered_at')),
          q(sb.from('org_settings').select('name,legal_form,address,siret,rna,ape,email,website').eq('id', 1).maybeSingle()),
        ]);
        // Les deux tables du bilan arrivent avec la mise à jour de schema.sql : sans elles, le bilan marche quand même
        let entries = [];
        let ready = true;
        try { entries = await q(sb.from('activity_entries').select('*').order('day')); } catch (e) { if (missing(e)) ready = false; else throw e; }
        return { quotes: quotes || [], invoices: invoices || [], clients: clients || [], projects: projects || [], org: org || {}, entries: entries || [], ready };
      },
      async visits(from, to) {
        const r = await sb.rpc('site_stats_range', { p_from: from, p_to: to });
        if (!r.error) return r.data;
        if (!missing(r.error)) throw r.error;
        // Base pas encore à jour : les N derniers jours (juste si la période finit aujourd'hui)
        const days = Math.round((Date.now() - new Date(`${from}T00:00:00`).getTime()) / 86400000) + 1;
        const r2 = await sb.rpc('site_stats', { p_days: Math.min(400, Math.max(1, days)) });
        if (r2.error) throw r2.error;
        return { ...r2.data, approx: true };
      },
      async notes(period) {
        try { return await q(sb.from('activity_notes').select('*').eq('period', period).maybeSingle()); } catch (e) { if (missing(e)) return null; throw e; }
      },
      async saveNotes(period, patch) {
        const cur = await q(sb.from('activity_notes').select('period').eq('period', period).maybeSingle());
        if (cur) await q(sb.from('activity_notes').update(patch).eq('period', period).select().single());
        else await q(sb.from('activity_notes').insert({ period, ...patch }).select().single());
      },
      addEntry: (row) => q(sb.from('activity_entries').insert(row).select().single()),
      updateEntry: (id, row) => q(sb.from('activity_entries').update(row).eq('id', id).select().single()),
      removeEntry: (id) => q(sb.from('activity_entries').delete().eq('id', id)),
    };
  }

  // Essai sur l'ordinateur (127.0.0.1, ?bilan&mock) : une année inventée
  function blMock() {
    const Y = new Date().getFullYear();
    const T = (o) => ({ gross: o.g, offered: o.o || 0, discount: 0, net: o.g - (o.o || 0), total: o.g - (o.o || 0), hours: o.h || 0 });
    const quotes = [
      { id: 'q1', number: `DEV-${Y}-001`, status: 'paid', client: { org: 'Wingrow Festival' }, client_id: 'c1', title: 'Couverture vidéo', event_date: `${Y}-09-11`, event_end: `${Y}-09-12`, event_place: 'Saint-Brieuc', totals: T({ g: 8160, o: 6160, h: 40 }), sent_at: `${Y}-06-02T10:00:00Z`, accepted_at: `${Y}-06-05T10:00:00Z` },
      { id: 'q2', number: `DEV-${Y}-002`, status: 'invoiced', client: { org: 'Pagaille Festival' }, client_id: 'c2', title: 'Aftermovie', event_date: `${Y}-08-28`, event_place: 'Bordeaux', totals: T({ g: 2400, o: 400, h: 32 }), sent_at: `${Y}-05-10T10:00:00Z`, accepted_at: `${Y}-05-20T10:00:00Z` },
      { id: 'q3', number: `DEV-${Y}-003`, status: 'accepted', client: { name: 'Léa Martin' }, client_id: 'c3', title: 'Clip « Nuit blanche »', event_date: `${Y}-11-15`, event_place: 'Rennes', totals: T({ g: 900, h: 18 }), sent_at: `${Y}-10-01T10:00:00Z`, accepted_at: `${Y}-10-04T10:00:00Z` },
      { id: 'q4', number: `DEV-${Y}-004`, status: 'refused', client: { org: 'Club de rugby' }, title: 'Saison', totals: T({ g: 1500 }), sent_at: `${Y}-10-12T10:00:00Z` },
      { id: 'q5', number: `DEV-${Y}-005`, status: 'sent', client: { org: 'Asso Ondes' }, title: 'Concert', totals: T({ g: 700 }), sent_at: `${Y}-11-25T10:00:00Z` },
    ];
    const invoices = [
      { id: 'f1', quote_id: 'q1', kind: 'acompte', net: 600, issued_at: `${Y}-06-06T10:00:00Z`, paid_at: `${Y}-06-12T10:00:00Z` },
      { id: 'f2', quote_id: 'q1', kind: 'solde', net: 1400, issued_at: `${Y}-09-15T10:00:00Z`, paid_at: `${Y}-10-02T10:00:00Z` },
      { id: 'f3', quote_id: 'q2', kind: 'totale', net: 2000, issued_at: `${Y}-09-01T10:00:00Z`, paid_at: null },
      { id: 'f4', quote_id: 'q3', kind: 'acompte', net: 270, issued_at: `${Y}-10-05T10:00:00Z`, paid_at: `${Y}-10-07T10:00:00Z` },
    ];
    const projects = [
      { id: 'p1', title: 'Wingrow récaps', client_name: 'Wingrow Festival', created_at: `${Y}-09-11T10:00:00Z`, approved_at: `${Y}-09-14T10:00:00Z`, delivered_at: `${Y}-09-15T10:00:00Z` },
      { id: 'p2', title: 'Pagaille aftermovie', client_name: 'Pagaille', created_at: `${Y}-08-30T10:00:00Z`, approved_at: `${Y}-09-20T10:00:00Z`, delivered_at: `${Y}-09-21T10:00:00Z` },
      { id: 'p3', title: 'Nuit blanche', client_name: 'Léa Martin', created_at: `${Y}-11-16T10:00:00Z`, approved_at: null, delivered_at: null },
    ];
    let entries = [
      { id: 'e1', day: `${Y}-03-14`, client: 'Les Ardentes', title: 'Aftermovie', place: 'Liège', amount: 0, offered: 1800, hours: 45, paid: true, note: '' },
      { id: 'e2', day: `${Y}-07-04`, client: 'So La Lune', title: 'Captation concert', place: 'Bordeaux', amount: 450, offered: 0, hours: 12, paid: true, note: '' },
    ];
    const notes = {};
    return {
      async load() {
        await pfWait(200);
        return { quotes, invoices, clients: [{ id: 'c1', org: 'Wingrow Festival', is_pro: true, created_at: `${Y}-06-01T00:00:00Z` }, { id: 'c2', org: 'Pagaille Festival', is_pro: true }, { id: 'c3', name: 'Léa Martin', is_pro: false }], projects, org: { name: 'BORDZZ.', legal_form: 'Association loi 1901', address: '41 rue Lagrange, 33000 Bordeaux', siret: '132 835 489 00015', rna: 'W332037969', email: 'bordzz.asso@gmail.com', website: 'bordzz.fr' }, entries: entries.slice(), ready: true };
      },
      async visits(from, to) {
        await pfWait(200);
        const a = new Date(`${from}T00:00:00`);
        const b = new Date(Math.min(new Date(`${to}T00:00:00`).getTime(), Date.now()));
        const stats = [];
        for (let d = new Date(a); d <= b; d.setDate(d.getDate() + 1)) stats.push({ day: d.toISOString().slice(0, 10), daily: 10 + (d.getDate() % 9) * 3 });
        const total = stats.reduce((s, x) => s + x.daily, 0);
        return { from, to, hits: { hits: [
          { path: '/', event: false, count: Math.round(total * 0.8), stats },
          { path: '/en', event: false, count: Math.round(total * 0.2), stats: [] },
          { path: 'video-les-ardentes-aftermovie', event: true, count: 412 }, { path: 'video-pagaille-aftermovie', event: true, count: 268 },
          { path: 'video-pagaille-aftermovie-vu-fin', event: true, count: 91 },
          { path: 'contact-mail', event: true, count: 38 }, { path: 'contact-instagram', event: true, count: 64 }, { path: 'contact-copie', event: true, count: 12 },
        ] }, refs: { stats: [{ name: '', count: Math.round(total * 0.4) }, { name: 'Instagram', count: Math.round(total * 0.35) }, { name: 'Google', count: Math.round(total * 0.15) }] } };
      },
      async notes(period) { await pfWait(50); return notes[period] || null; },
      async saveNotes(period, patch) { await pfWait(100); notes[period] = { ...(notes[period] || {}), ...patch }; },
      async addEntry(row) { const r = { id: `e${Date.now()}`, ...row }; entries.push(r); return r; },
      async updateEntry(id, row) { entries = entries.map((e) => (e.id === id ? { ...e, ...row } : e)); return entries.find((e) => e.id === id); },
      async removeEntry(id) { entries = entries.filter((e) => e.id !== id); },
    };
  }

  const BL_DONE = ['accepted', 'invoiced', 'paid'];
  const blPad = (n) => String(n).padStart(2, '0');
  const blIso = (d) => `${d.getFullYear()}-${blPad(d.getMonth() + 1)}-${blPad(d.getDate())}`;
  // Une date de la base (jour « 2026-09-11 » ou instant « 2026-09-11T08:00:00Z ») → jour local « AAAA-MM-JJ »
  const blDay = (v) => {
    if (!v) return '';
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? '' : blIso(d);
  };
  const blFmtDay = (d, opt = { day: 'numeric', month: 'long', year: 'numeric' }) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', opt) : '');
  const blNum = (n) => Number(n || 0).toLocaleString('fr-FR', { maximumFractionDigits: 1 });
  const blKey = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

  // Tous les chiffres du bilan, pour une période [from, to] (jours inclus)
  function blCompute(D, from, to) {
    const inP = (d) => !!d && d >= from && d <= to;
    const byQuote = new Map();
    D.invoices.forEach((f) => {
      const r = byQuote.get(f.quote_id) || { billed: 0, paid: 0 };
      r.billed += Number(f.net || 0);
      if (f.kind !== 'avoir' && f.paid_at) r.paid += Number(f.net || 0);
      byQuote.set(f.quote_id, r);
    });
    const clientName = (q) => (q.client && (q.client.org || q.client.name)) || '—';

    // Les prestations : devis acceptés (date de l'événement, sinon de l'accord) + ajouts à la main
    const all = [];
    D.quotes.filter((q) => BL_DONE.includes(q.status)).forEach((q) => {
      const t = q.totals || {};
      const net = Number(t.net ?? t.total ?? 0);
      const offered = Number(t.offered || 0);
      const gross = Number(t.gross ?? (Number(t.subtotal ?? net) + offered));
      const inv = byQuote.get(q.id) || { billed: 0, paid: 0 };
      all.push({
        day: blDay(q.event_date) || blDay(q.accepted_at), end: blDay(q.event_end), client: clientName(q), clientKey: q.client_id || blKey(clientName(q)),
        title: q.title || q.number, place: q.event_place || '', gross, offered, discount: Number(t.discount || 0), net, hours: Number(t.hours || 0),
        billed: inv.billed, paid: inv.paid, ref: q.number, manual: false,
      });
    });
    D.entries.forEach((e) => {
      const amount = Number(e.amount || 0);
      all.push({
        day: e.day, end: '', client: e.client || '—', clientKey: blKey(e.client || e.title), title: e.title || '—', place: e.place || '',
        gross: amount + Number(e.offered || 0), offered: Number(e.offered || 0), discount: 0, net: amount, hours: Number(e.hours || 0),
        billed: amount, paid: e.paid ? amount : 0, ref: 'Ajout', manual: true, entry: e,
      });
    });
    all.sort((a, b) => (a.day || '').localeCompare(b.day || ''));
    const jobs = all.filter((j) => inP(j.day));
    const sum = (arr, k) => arr.reduce((s, x) => s + Number(x[k] || 0), 0);

    // L'argent, au fil des factures (un avoir compte en négatif)
    const manualIn = D.entries.filter((e) => inP(e.day));
    const billed = D.invoices.filter((f) => inP(blDay(f.issued_at))).reduce((s, f) => s + Number(f.net || 0), 0) + sum(manualIn, 'amount');
    const cashed = D.invoices.filter((f) => f.kind !== 'avoir' && inP(blDay(f.paid_at))).reduce((s, f) => s + Number(f.net || 0), 0)
      + manualIn.filter((e) => e.paid).reduce((s, e) => s + Number(e.amount || 0), 0);
    const due = D.invoices.filter((f) => f.kind !== 'avoir' && !f.paid_at && !f.cancelled_at && blDay(f.issued_at) && blDay(f.issued_at) <= to).reduce((s, f) => s + Number(f.net || 0), 0)
      + manualIn.filter((e) => !e.paid).reduce((s, e) => s + Number(e.amount || 0), 0);

    // Mois par mois (24 au plus)
    const months = [];
    const m0 = new Date(`${from}T12:00:00`);
    for (let d = new Date(m0.getFullYear(), m0.getMonth(), 1); blIso(d) <= to && months.length < 24; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      months.push({ key: `${d.getFullYear()}-${blPad(d.getMonth() + 1)}`, label: d.toLocaleDateString('fr-FR', { month: 'short' }).replace('.', ''), year: d.getFullYear(), billed: 0, cashed: 0, jobs: 0 });
    }
    const mAt = (d) => months.find((m) => d && d.startsWith(m.key));
    D.invoices.forEach((f) => {
      const di = blDay(f.issued_at); if (inP(di) && mAt(di)) mAt(di).billed += Number(f.net || 0);
      const dp = blDay(f.paid_at); if (f.kind !== 'avoir' && inP(dp) && mAt(dp)) mAt(dp).cashed += Number(f.net || 0);
    });
    manualIn.forEach((e) => { const m = mAt(e.day); if (m) { m.billed += Number(e.amount || 0); if (e.paid) m.cashed += Number(e.amount || 0); } });
    jobs.forEach((j) => { const m = mAt(j.day); if (m) m.jobs += 1; });

    // Clients : combien, lesquels, nouveaux (première prestation pendant la période)
    const firstSeen = new Map();
    all.forEach((j) => { if (j.day && (!firstSeen.has(j.clientKey) || j.day < firstSeen.get(j.clientKey))) firstSeen.set(j.clientKey, j.day); });
    const clients = new Map();
    jobs.forEach((j) => {
      const c = clients.get(j.clientKey) || { name: j.client, jobs: 0, net: 0, offered: 0 };
      c.jobs += 1; c.net += j.net; c.offered += j.offered;
      clients.set(j.clientKey, c);
    });
    const newClients = [...clients.keys()].filter((k) => inP(firstSeen.get(k))).length;
    const places = [...new Set(jobs.map((j) => j.place.trim()).filter(Boolean))];

    // Devis envoyés pendant la période, et ce qu'ils sont devenus
    const sent = D.quotes.filter((q) => inP(blDay(q.sent_at)));
    const won = sent.filter((q) => BL_DONE.includes(q.status));
    const lost = sent.filter((q) => ['refused', 'expired', 'cancelled'].includes(q.status));

    // Heures : seulement les prestations où elles sont connues
    const withH = jobs.filter((j) => j.hours > 0);
    const hours = sum(withH, 'hours');

    return {
      from, to, jobs, months,
      money: { billed, cashed, due },
      value: { gross: sum(jobs, 'gross'), offered: sum(jobs, 'offered'), discount: sum(jobs, 'discount'), net: sum(jobs, 'net') },
      hours, hourRate: hours ? sum(withH, 'net') / hours : null, hoursJobs: withH.length,
      clients: [...clients.values()].sort((a, b) => b.net + b.offered - (a.net + a.offered) || a.name.localeCompare(b.name)), newClients, places,
      quotes: { sent: sent.length, won: won.length, lost: lost.length, open: sent.length - won.length - lost.length },
      videos: {
        approved: D.projects.filter((p) => inP(blDay(p.approved_at))).length,
        delivered: D.projects.filter((p) => inP(blDay(p.delivered_at))).length,
        started: D.projects.filter((p) => inP(blDay(p.created_at))).length,
      },
      manual: jobs.filter((j) => j.manual).length,
    };
  }

  // Les visites (format GoatCounter) → quelques chiffres simples
  function blVisits(v) {
    if (!v) return null;
    const hits = (v.hits && v.hits.hits) || [];
    const pages = hits.filter((h) => !h.event);
    const ev = hits.filter((h) => h.event);
    const n = (re) => ev.filter((h) => re.test(h.path)).reduce((s, h) => s + (h.count || 0), 0);
    const refs = ((v.refs && v.refs.stats) || []).map((r) => ({ name: r.name || 'Accès direct (lien, favori, appli)', count: r.count || 0 })).filter((r) => r.count);
    return {
      visits: pages.reduce((s, h) => s + (h.count || 0), 0),
      en: pages.filter((h) => /^\/en\b/.test(h.path)).reduce((s, h) => s + (h.count || 0), 0),
      opened: n(/^video-(?!.*-vu-(25|50|75|fin)$)/),
      finished: n(/^video-.*-vu-fin$/),
      contacts: n(/^contact-/),
      refs: refs.slice(0, 5),
      approx: !!v.approx,
    };
  }

  async function startBilan(api, me = {}) {
    show('bilan');
    document.title = 'Bilan d\'activité · BORDZZ';
    const stateEl = $('[data-bl-state]');
    const bar = $('[data-bl-bar]');
    const sheet = $('[data-bl-sheet]');
    const extra = $('[data-bl-extra]');
    let D = null;
    let V = null;
    let vErr = '';
    let notes = { highlights: '', outlook: '' };
    let notesOk = true;
    const today = blIso(new Date());
    const Y = new Date().getFullYear();

    // La période : ?bilan=2026, ?bilan=12mois ou ?bilan=2026-01-01_2026-06-30 (année civile en cours par défaut)
    function parsePeriod(v) {
      if (/^\d{4}$/.test(v || '')) return { from: `${v}-01-01`, to: `${v}-12-31`, key: v };
      if (v === '12mois') { const d = new Date(); d.setFullYear(d.getFullYear() - 1); d.setDate(d.getDate() + 1); return { from: blIso(d), to: today, key: v }; }
      const m = String(v || '').match(/^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/);
      if (m && m[1] <= m[2]) return { from: m[1], to: m[2], key: v };
      return { from: `${Y}-01-01`, to: `${Y}-12-31`, key: String(Y) };
    }
    let P = parsePeriod(params.get('bilan'));
    const periodId = () => `${P.from}_${P.to}`;
    const periodLabel = () => {
      if (/^\d{4}$/.test(P.key)) return `Année ${P.key}`;
      const a = new Date(`${P.from}T12:00:00`); const b = new Date(`${P.to}T12:00:00`);
      const sameY = a.getFullYear() === b.getFullYear();
      return `Du ${a.toLocaleDateString('fr-FR', sameY ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' })} au ${blFmtDay(P.to)}`;
    };

    function years() {
      const set = new Set([Y]);
      if (D) {
        D.quotes.forEach((q) => [q.sent_at, q.accepted_at, q.event_date].forEach((d) => { const s = blDay(d); if (s) set.add(Number(s.slice(0, 4))); }));
        D.invoices.forEach((f) => { const s = blDay(f.issued_at); if (s) set.add(Number(s.slice(0, 4))); });
        D.entries.forEach((e) => { if (e.day) set.add(Number(e.day.slice(0, 4))); });
      }
      return [...set].filter((y) => y >= 2020 && y <= Y + 1).sort((a, b) => b - a);
    }

    function setPeriod(key, { push = true } = {}) {
      P = parsePeriod(key);
      if (push) history.replaceState(null, '', `?bilan=${encodeURIComponent(P.key)}`);
      renderBar();
      loadPeriod();
    }

    function renderBar() {
      const fromIn = hx('input', { type: 'date', value: P.from, 'aria-label': 'Du' });
      const toIn = hx('input', { type: 'date', value: P.to, 'aria-label': 'Au' });
      const custom = () => { if (fromIn.value && toIn.value && fromIn.value <= toIn.value) setPeriod(`${fromIn.value}_${toIn.value}`); };
      fromIn.addEventListener('change', custom);
      toIn.addEventListener('change', custom);
      put(bar,
        hx('div', { class: 'bl__periods', role: 'group', 'aria-label': 'Période' },
          years().map((y) => hx('button', { class: 'chip', type: 'button', 'aria-pressed': String(P.key === String(y)), onclick: () => setPeriod(String(y)), text: String(y) })),
          hx('button', { class: 'chip', type: 'button', 'aria-pressed': String(P.key === '12mois'), onclick: () => setPeriod('12mois'), text: '12 derniers mois' }),
          hx('span', { class: 'bl__dates' }, fromIn, hx('span', { text: '→' }), toIn)),
        hx('div', { class: 'bl__acts' },
          hx('button', { class: 'btn btn--ghost', type: 'button', onclick: exportCsv, text: 'Tableau (CSV)' }),
          hx('button', { class: 'btn btn--rec', type: 'button', onclick: () => window.print(), text: 'Imprimer / PDF' })));
    }

    async function loadPeriod() {
      if (!D) return;
      const my = Symbol('p');
      loadPeriod.cur = my;
      render();
      V = null; vErr = '';
      const pid = periodId();
      const [v, n] = await Promise.allSettled([api.visits(P.from, P.to), api.notes(pid)]);
      if (loadPeriod.cur !== my) return;
      if (v.status === 'fulfilled') V = blVisits(v.value); else vErr = fr(v.reason);
      if (n.status === 'fulfilled') { notes = { highlights: (n.value && n.value.highlights) || '', outlook: (n.value && n.value.outlook) || '' }; notesOk = D.ready; } else { notesOk = false; }
      render();
    }

    // ---------- La feuille ----------
    const kpi = (label, value, sub, cls = '') => hx('div', { class: `bl__kpi ${cls}` },
      hx('span', { class: 'bl__kpi-l', text: label }), hx('span', { class: 'bl__kpi-v', text: value }), sub ? hx('span', { class: 'bl__kpi-s', text: sub }) : null);
    const sec = (title, ...kids) => hx('section', { class: 'bl__sec' }, hx('h2', { class: 'bl__h', text: title }), ...kids);

    let saveT = 0;
    function noteBox(key, title, hint) {
      const ta = hx('textarea', { class: 'bl__ta', rows: '5', maxlength: '6000', placeholder: hint, 'aria-label': title });
      ta.value = notes[key] || '';
      const printed = hx('div', { class: 'bl__print-text', text: notes[key] || '' });
      const status = hx('span', { class: 'bl__saved no-print', text: '' });
      ta.addEventListener('input', () => {
        notes[key] = ta.value;
        printed.textContent = ta.value;
        box.classList.toggle('is-empty', !ta.value.trim());
        if (!notesOk) { status.textContent = 'Non enregistré : relancez supabase/schema.sql pour garder ces textes.'; return; }
        status.textContent = '…';
        clearTimeout(saveT);
        const pid = periodId();
        saveT = setTimeout(async () => {
          try { await api.saveNotes(pid, { highlights: notes.highlights, outlook: notes.outlook, updated_by: me.name || me.email || '' }); status.textContent = 'Enregistré'; } catch (e) { status.textContent = fr(e); }
        }, 900);
      });
      const box = sec(title, ta, printed, status);
      box.classList.add('bl__notes');
      box.classList.toggle('is-empty', !(notes[key] || '').trim());
      return box;
    }

    function chart(C) {
      const ms = C.months;
      if (!ms.some((m) => m.billed || m.cashed)) return hx('p', { class: 'bl__empty', text: 'Aucune facture sur cette période.' });
      const ns = 'http://www.w3.org/2000/svg';
      const W = 760; const H = 190; const top = 14; const base = H - 22;
      const max = Math.max(...ms.map((m) => Math.max(m.billed, m.cashed)), 1);
      const slot = W / ms.length; const bw = Math.min(16, slot * 0.32);
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      svg.setAttribute('class', 'bl__chart');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', `Facturé et encaissé par mois : ${ms.map((m) => `${m.label} ${eur0(m.billed)} / ${eur0(m.cashed)}`).join(', ')}`);
      const mk = (tag, attrs, text) => { const e = document.createElementNS(ns, tag); Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, String(v))); if (text) e.textContent = text; svg.append(e); return e; };
      mk('line', { x1: 0, x2: W, y1: base, y2: base, class: 'bl__axis' });
      ms.forEach((m, i) => {
        const cx = slot * i + slot / 2;
        const h1 = (Math.max(0, m.billed) / max) * (base - top);
        const h2 = (Math.max(0, m.cashed) / max) * (base - top);
        const b1 = mk('rect', { x: cx - bw - 1, y: base - h1, width: bw, height: h1, class: 'bl__b1' });
        b1.append(Object.assign(document.createElementNS(ns, 'title'), { textContent: `${m.label} ${m.year} — facturé ${eur0(m.billed)}` }));
        const b2 = mk('rect', { x: cx + 1, y: base - h2, width: bw, height: h2, class: 'bl__b2' });
        b2.append(Object.assign(document.createElementNS(ns, 'title'), { textContent: `${m.label} ${m.year} — encaissé ${eur0(m.cashed)}` }));
        mk('text', { x: cx, y: H - 6, 'text-anchor': 'middle', class: 'bl__ml' }, m.label);
      });
      mk('text', { x: 0, y: 10, class: 'bl__ml' }, `max ${eur0(max)}`);
      return hx('figure', { class: 'bl__fig' }, svg,
        hx('figcaption', { class: 'bl__legend' }, hx('span', { class: 'bl__k1', text: 'Facturé' }), hx('span', { class: 'bl__k2', text: 'Encaissé' })));
    }

    function render() {
      const O = D.org || {};
      const C = blCompute(D, P.from, P.to);
      const pct = C.value.gross ? Math.round((C.value.offered / C.value.gross) * 100) : 0;
      const sentence = C.jobs.length
        ? `${periodLabel().replace(/^Année/, 'En')}, ${O.name ? O.name.replace(/\.$/, '') : 'BORDZZ'} a réalisé ${plural(C.jobs.length, 'prestation', 'prestations')} pour ${plural(C.clients.length, 'client', 'clients')}`
          + `${C.places.length ? ` (${C.places.slice(0, 4).join(', ')}${C.places.length > 4 ? '…' : ''})` : ''}, pour une valeur totale de ${eur0(C.value.gross)}`
          + `${C.value.offered ? `, dont ${eur0(C.value.offered)} offerts (${pct} %)` : ''}. L'association a facturé ${eur0(C.money.billed)} et encaissé ${eur0(C.money.cashed)} sur la période.`
        : 'Aucune prestation enregistrée sur cette période. Ajoutez celles faites avant l\'outil plus bas (« Prestations ajoutées à la main »).';

      const head = hx('header', { class: 'bl__head' },
        hx('div', { class: 'bl__brand' }, hx('span', { class: 'bl__mark', 'aria-hidden': 'true' }),
          hx('p', { class: 'bl__org' }, hx('b', { text: O.name || 'BORDZZ.' }), hx('br'), [O.legal_form, O.address].filter(Boolean).join(' · '), hx('br'),
            [O.siret && `SIRET ${O.siret}`, O.rna && `RNA ${O.rna}`].filter(Boolean).join(' · '), hx('br'), [O.email, O.website].filter(Boolean).join(' · '))),
        hx('div', { class: 'bl__kind' }, hx('p', { class: 'bl__type', text: 'Bilan d\'activité' }), hx('p', { class: 'bl__period', text: periodLabel() }),
          hx('p', { class: 'bl__gen', text: `${P.from !== `${P.key}-01-01` ? `${blFmtDay(P.from)} – ${blFmtDay(P.to)} · ` : ''}établi le ${blFmtDay(today)}` })));

      const kpis = hx('div', { class: 'bl__kpis' },
        kpi('Prestations', String(C.jobs.length), C.manual ? `dont ${C.manual} ajoutée${C.manual > 1 ? 's' : ''} à la main` : `${plural(C.clients.length, 'client', 'clients')}`),
        kpi('Valeur totale', eur0(C.value.gross), 'de tout le travail et du matériel'),
        kpi('Offert', eur0(C.value.offered), C.value.gross ? `${pct} % de la valeur, donnés aux projets` : '—', C.value.offered ? 'is-gift' : ''),
        kpi('Facturé', eur0(C.money.billed), 'hors taxes, avoirs déduits'),
        kpi('Encaissé', eur0(C.money.cashed), C.money.due ? `${eur0(C.money.due)} encore à encaisser` : 'rien en attente'),
        kpi('Heures de travail', C.hours ? `${blNum(C.hours)} h` : '—', C.hours ? `estimées, sur ${plural(C.hoursJobs, 'prestation', 'prestations')}` : 'pas d\'heures renseignées'),
        kpi('Taux horaire réel', C.hourRate != null ? `${eur0(C.hourRate)}/h` : '—', C.hourRate != null ? 'part payante ÷ heures (offert exclu)' : 'il faut des heures dans les devis'),
        kpi('Clients', String(C.clients.length), C.newClients ? `dont ${C.newClients} nouveau${C.newClients > 1 ? 'x' : ''}` : 'tous déjà venus avant'),
        kpi('Devis envoyés', String(C.quotes.sent), C.quotes.sent ? `${plural(C.quotes.won, 'accepté', 'acceptés')} · ${plural(C.quotes.lost, 'refusé', 'refusés')} · ${C.quotes.open} en cours` : '—'),
        kpi('Vidéos validées', String(C.videos.approved), `${plural(C.videos.delivered, 'livraison', 'livraisons')} · ${plural(C.videos.started, 'projet ouvert', 'projets ouverts')}`),
        kpi('Visites du site', V ? blNum(V.visits) : '—', V ? `${V.en ? `dont ${blNum(V.en)} en anglais · ` : ''}${blNum(V.opened)} vidéos ouvertes` : (vErr ? 'indisponible' : 'chargement…')),
        kpi('Contacts', V ? blNum(V.contacts) : '—', V ? 'clics sur le mail, l\'adresse, Instagram' : ''));

      const totalRow = hx('tr', { class: 'bl__tot' }, hx('td', { colspan: '4', text: `Total · ${plural(C.jobs.length, 'prestation', 'prestations')}` }),
        hx('td', { class: 'num', text: eur0(C.value.gross) }), hx('td', { class: 'num', text: C.value.offered ? eur0(C.value.offered) : '—' }),
        hx('td', { class: 'num', text: eur0(C.value.net) }), hx('td', { text: '' }));
      const state = (j) => {
        if (j.manual) return j.net ? (j.paid >= j.net - 0.01 ? 'Payé' : 'À encaisser') : 'Offert';
        if (!j.net) return 'Offert';
        if (j.paid >= j.net - 0.01) return 'Payé';
        if (j.billed > 0.01) return j.paid > 0.01 ? 'Acompte payé' : 'Facturé';
        return 'À facturer';
      };
      const table = C.jobs.length ? hx('div', { class: 'bl__scroll' }, hx('table', { class: 'bl__table' },
        hx('thead', {}, hx('tr', {}, ['Date', 'Client', 'Prestation', 'Lieu', 'Valeur', 'Offert', 'Payant', 'État'].map((t, i) => hx('th', { class: i >= 4 && i <= 6 ? 'num' : '', text: t })))),
        hx('tbody', {}, C.jobs.map((j) => hx('tr', { class: j.manual ? 'is-manual' : '' },
          hx('td', { class: 'nowrap', text: blFmtDay(j.day, { day: 'numeric', month: 'short' }) + (j.end && j.end !== j.day ? ` → ${blFmtDay(j.end, { day: 'numeric', month: 'short' })}` : '') }),
          hx('td', { text: j.client }), hx('td', {}, j.title, j.manual ? hx('sup', { text: '*' }) : null), hx('td', { text: j.place }),
          hx('td', { class: 'num', text: eur0(j.gross) }), hx('td', { class: `num${j.offered ? ' is-gift' : ''}`, text: j.offered ? eur0(j.offered) : '—' }),
          hx('td', { class: 'num', text: eur0(j.net) }), hx('td', { class: 'bl__st', text: state(j) }))), totalRow)),
      C.manual ? hx('p', { class: 'bl__fn', text: '* Prestation ajoutée à la main (faite avant l\'outil de devis, ou en dehors).' }) : null)
        : hx('p', { class: 'bl__empty', text: 'Aucune prestation sur cette période.' });

      const clientsList = C.clients.length ? hx('ol', { class: 'bl__list' }, C.clients.slice(0, 12).map((c) => hx('li', {},
        hx('b', { text: c.name }), hx('span', { text: [plural(c.jobs, 'prestation', 'prestations'), c.net ? eur0(c.net) : '', c.offered ? `${eur0(c.offered)} offerts` : ''].filter(Boolean).join(' · ') }))))
        : hx('p', { class: 'bl__empty', text: 'Aucun client sur cette période.' });

      const site = V ? hx('div', { class: 'bl__site' },
        hx('p', {}, `${blNum(V.visits)} visites sur bordzz.fr${V.en ? ` (dont ${blNum(V.en)} sur la version anglaise)` : ''}, ${blNum(V.opened)} vidéos ouvertes${V.finished ? `, ${blNum(V.finished)} regardées jusqu'au bout` : ''}, ${blNum(V.contacts)} prises de contact depuis le site.`),
        V.refs.length ? hx('p', { class: 'bl__muted' }, `D'où viennent les visiteurs : ${V.refs.map((r) => `${r.name} (${blNum(r.count)})`).join(', ')}.`) : null,
        V.approx ? hx('p', { class: 'bl__muted no-print', text: 'Base pas à jour : visites des derniers jours jusqu\'à aujourd\'hui, pas exactement la période. Relancez supabase/schema.sql.' }) : null)
        : hx('p', { class: 'bl__empty', text: vErr ? `Visites indisponibles : ${vErr}` : 'Chargement des visites…' });

      put(sheet,
        head,
        hx('p', { class: 'bl__lede', text: sentence }),
        kpis,
        noteBox('highlights', 'Faits marquants', 'Ce que l\'AG doit retenir : les projets phares, les rencontres, le matériel acheté, les nouveaux membres… (s\'imprime tel quel ; laissé vide, la partie disparaît du PDF)'),
        sec('Mois par mois', chart(C)),
        sec('Les prestations', table),
        hx('div', { class: 'bl__two' }, sec('Les clients', clientsList),
          sec('Les lieux', C.places.length ? hx('p', { text: C.places.join(' · ') }) : hx('p', { class: 'bl__empty', text: 'Aucun lieu indiqué dans les devis.' }))),
        sec('Le site et les vidéos', site),
        noteBox('outlook', 'Perspectives', 'Les projets de l\'année prochaine, les besoins (matériel, subventions, bénévoles)…'),
        hx('footer', { class: 'bl__foot' },
          `Sources : devis et factures de l'espace BORDZZ (montants hors taxes ; « valeur totale » = prix avant ce qui est offert ; « offert » = lignes ou remises données au projet)`
          + `${C.manual ? ', prestations ajoutées à la main' : ''}, projets de l'espace client, statistiques du site (GoatCounter, sans cookies). Heures : estimations saisies dans les devis.`));
      renderExtra();
    }

    // ---------- Les prestations ajoutées à la main (pas imprimé) ----------
    let editing = null;
    function renderExtra() {
      if (!D.ready) {
        put(extra, hx('section', { class: 'bl__x' }, hx('h2', { class: 'bl__xh', text: 'Prestations ajoutées à la main' }),
          hx('p', { class: 'bl__muted', text: 'Pour ajouter les prestations faites avant l\'outil de devis, relancez d\'abord supabase/schema.sql dans Supabase (SQL Editor).' })));
        return;
      }
      const list = D.entries.slice().sort((a, b) => (b.day || '').localeCompare(a.day || ''));
      const row = (e) => hx('li', { class: 'bl__xrow' },
        hx('span', { class: 'nowrap', text: blFmtDay(e.day, { day: 'numeric', month: 'short', year: 'numeric' }) }),
        hx('b', { text: [e.client, e.title].filter(Boolean).join(' — ') }),
        hx('span', { text: `${eur0(e.amount)}${Number(e.offered) ? ` + ${eur0(e.offered)} offerts` : ''}${Number(e.hours) ? ` · ${blNum(e.hours)} h` : ''}${e.paid ? '' : ' · à encaisser'}` }),
        hx('span', { class: 'bl__xacts' },
          hx('button', { class: 'link', type: 'button', onclick: () => { editing = e; renderExtra(); }, text: 'Modifier' }),
          hx('button', { class: 'link', type: 'button', text: 'Retirer', onclick: async () => {
            if (!window.confirm(`Retirer « ${[e.client, e.title].filter(Boolean).join(' — ')} » du bilan ?`)) return;
            try { await api.removeEntry(e.id); D.entries = D.entries.filter((x) => x.id !== e.id); toast('Prestation retirée.', true); render(); } catch (err) { toast(fr(err)); }
          } })));
      const e0 = editing || {};
      const f = (label, input) => hx('label', { class: 'field' }, label, input);
      const inp = {
        day: hx('input', { type: 'date', required: true, value: e0.day || '' }),
        client: hx('input', { type: 'text', maxlength: '200', value: e0.client || '', placeholder: 'Les Ardentes' }),
        title: hx('input', { type: 'text', maxlength: '200', value: e0.title || '', placeholder: 'Aftermovie' }),
        place: hx('input', { type: 'text', maxlength: '200', value: e0.place || '', placeholder: 'Liège' }),
        amount: hx('input', { type: 'text', inputmode: 'decimal', value: e0.amount != null ? String(e0.amount).replace('.', ',') : '', placeholder: '0' }),
        offered: hx('input', { type: 'text', inputmode: 'decimal', value: e0.offered != null && Number(e0.offered) ? String(e0.offered).replace('.', ',') : '', placeholder: '0' }),
        hours: hx('input', { type: 'text', inputmode: 'decimal', value: e0.hours != null && Number(e0.hours) ? String(e0.hours).replace('.', ',') : '', placeholder: '0' }),
        paid: hx('input', { type: 'checkbox' }),
      };
      inp.paid.checked = e0.paid !== false;
      const numOf = (x) => { const v = dvNum(x.value); return v === null ? 0 : v; };
      const form = hx('form', { class: 'bl__xform', onsubmit: async (ev) => {
        ev.preventDefault();
        const row = { day: inp.day.value, client: inp.client.value.trim(), title: inp.title.value.trim(), place: inp.place.value.trim(), amount: numOf(inp.amount), offered: numOf(inp.offered), hours: numOf(inp.hours), paid: inp.paid.checked };
        if (!row.day) { toast('Indiquez la date.'); return; }
        if (!row.client && !row.title) { toast('Indiquez au moins le client ou la prestation.'); return; }
        if ([row.amount, row.offered, row.hours].some((x) => !Number.isFinite(x) || x < 0)) { toast('Montants et heures : des nombres positifs (ex. 450 ou 1 200,50).'); return; }
        try {
          if (editing) { const r = await api.updateEntry(editing.id, row); D.entries = D.entries.map((x) => (x.id === editing.id ? r : x)); toast('Prestation modifiée.', true); }
          else { const r = await api.addEntry({ ...row, created_by: me.name || me.email || '' }); D.entries.push(r); toast('Prestation ajoutée au bilan.', true); }
          editing = null;
          renderBar();
          render();
        } catch (err) { toast(fr(err)); }
      } },
      hx('div', { class: 'bl__xgrid' },
        f('Date', inp.day), f('Client', inp.client), f('Prestation', inp.title), f('Lieu', inp.place),
        f('Montant payant (€ HT)', inp.amount), f('Valeur offerte (€)', inp.offered), f('Heures (estimées)', inp.hours),
        hx('label', { class: 'bl__check' }, inp.paid, ' Déjà payé')),
      hx('div', { class: 'bl__xbtns' },
        hx('button', { class: 'btn', type: 'submit', text: editing ? 'Enregistrer la modification' : 'Ajouter au bilan' }),
        editing ? hx('button', { class: 'link', type: 'button', onclick: () => { editing = null; renderExtra(); }, text: 'Annuler' }) : null));
      put(extra, hx('section', { class: 'bl__x' },
        hx('h2', { class: 'bl__xh', text: 'Prestations ajoutées à la main' }),
        hx('p', { class: 'bl__muted', text: 'Les prestations faites avant l\'outil de devis (ou sans devis) : elles comptent dans le bilan de leur date. Ce qui passe par un devis accepté est déjà compté, inutile de l\'ajouter.' }),
        form,
        list.length ? hx('ol', { class: 'bl__xlist' }, list.map(row)) : null));
    }

    function exportCsv() {
      if (!D) return;
      const C = blCompute(D, P.from, P.to);
      // Un texte qui commence par = + - @ serait exécuté comme une formule par Excel : une apostrophe le neutralise
      const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s) && !/^-?[\d,.]+$/.test(s)) s = `'${s}`; return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const n2 = (x) => (Math.round(Number(x || 0) * 100) / 100).toFixed(2).replace('.', ',');
      const lines = [['Date', 'Fin', 'Client', 'Prestation', 'Lieu', 'Référence', 'Valeur totale', 'Offert', 'Payant', 'Facturé', 'Encaissé', 'Heures'].join(';')]
        .concat(C.jobs.map((j) => [j.day, j.end, j.client, j.title, j.place, j.manual ? 'ajout à la main' : j.ref, n2(j.gross), n2(j.offered), n2(j.net), n2(j.billed), n2(j.paid), n2(j.hours)].map(cell).join(';')));
      const blob = new Blob([`﻿${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' });
      const a = hx('a', { href: URL.createObjectURL(blob), download: `bilan-bordzz-${P.from}_${P.to}.csv` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }

    stateEl.textContent = 'Chargement…';
    try {
      D = await api.load();
    } catch (e) {
      stateEl.textContent = fr(e);
      return;
    }
    stateEl.textContent = D.ready ? '' : 'Base pas à jour : relancez supabase/schema.sql pour ajouter des prestations à la main et garder les textes.';
    renderBar();
    loadPeriod();
  }

  // À la déconnexion, rien d'un client ne reste sur l'ordinateur (brouillons de devis, aperçu, portfolio en cours)
  function clearLocal() {
    const work = ['bz-dv-brouillon', PF_DRAFT];
    try {
      localStorage.removeItem('bz-devis-apercu');
      if (!work.some((k) => localStorage.getItem(k))) return;
      if (window.confirm('Un travail non enregistré (devis ou portfolio) est gardé sur cet appareil.\n\nOK : l\'effacer. Annuler : le garder pour la prochaine fois.')) work.forEach((k) => localStorage.removeItem(k));
    } catch (e) { /* stockage indisponible */ }
  }

  async function boot() {
    // Essai du portfolio sur l'ordinateur, sans compte ni envoi
    if (params.has('portfolio') && params.has('mock') && /^(127\.0\.0\.1|localhost)$/.test(location.hostname)) {
      mountNav('portfolio', { name: 'Alex' });
      startPortfolio(pfMock());
      return;
    }
    if (params.has('mfa') && params.has('mock') && /^(127\.0\.0\.1|localhost)$/.test(location.hostname)) {
      const enrolled = params.get('mfa') === 'deja';
      window.__mfa = { verified: false, unenrolled: 0 };
      startMfa({ auth: { mfa: {
        async listFactors() { return { data: { totp: enrolled ? [{ id: 'f1', status: 'verified' }] : [], all: enrolled ? [] : [{ id: 'old', factor_type: 'totp', status: 'unverified' }] }, error: null }; },
        async unenroll() { window.__mfa.unenrolled += 1; return { error: null }; },
        async enroll() { return { data: { id: 'f2', totp: { qr_code: 'data:image/svg+xml;utf-8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 10 10%22><rect width=%224%22 height=%224%22/></svg>', secret: 'JBSWY3DPEHPK3PXPJBSWY3DP' } }, error: null }; },
        async challengeAndVerify({ code }) { if (code === '123456') { window.__mfa.verified = true; return { error: null }; } return { error: { message: 'Invalid TOTP code entered' } }; },
      } } });
      return;
    }
    if (params.has('stats') && params.has('mock') && /^(127\.0\.0\.1|localhost)$/.test(location.hostname)) {
      mountNav('stats', { name: 'Alex' });
      startStats(stMock());
      return;
    }
    if (params.has('bilan') && params.has('mock') && /^(127\.0\.0\.1|localhost)$/.test(location.hostname)) {
      mountNav('bilan', { name: 'Alex' });
      startBilan(blMock(), { name: 'Alex' });
      return;
    }
    if (DEMO) {
      startReview(demoAdapter());
      return;
    }
    // Erreur renvoyée dans l'adresse par un lien expiré
    const hp = new URLSearchParams(location.hash.slice(1));
    const hashError = hp.get('error_description');
    try {
      await loadScript(SUPABASE_JS);
    } catch (e) {
      show('login');
      toast(fr(e));
      return;
    }
    const sb = window.supabase.createClient(E.supabaseUrl, E.supabaseKey, {
      auth: { flowType: 'implicit', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
    });
    const { data: { session } } = await sb.auth.getSession();
    if (location.hash && /access_token|error/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
    if (!session) {
      startLogin(sb, hashError);
      return;
    }
    $$('[data-logout]').forEach((b) => b.addEventListener('click', async () => {
      clearLocal();
      const { error } = await sb.auth.signOut();
      // Serveur injoignable : on ferme au moins la session de cet appareil
      if (error) await sb.auth.signOut({ scope: 'local' });
      location.href = './';
    }));
    const me = await whoami(sb, session);
    if (me.expired) {
      // L'équipe redonne mot de passe et code toutes les deux semaines (team_mfa_days dans schema.sql)
      await sb.auth.signOut({ scope: 'local' });
      startLogin(sb);
      toast('Par sécurité, l\'équipe se reconnecte toutes les deux semaines.');
      return;
    }
    if (me.needsMfa) { startMfa(sb); return; }
    if (me.role !== 'team') {
      if (PID) startReview(liveAdapter(sb, PID, me));
      else startHub(sb, me);
      return;
    }
    // L'équipe : le même menu partout ; « À faire » est l'accueil
    const page = PID ? 'projets' : ['portfolio', 'stats', 'bilan', 'devis', 'demandes', 'projets', 'taches', 'calendrier'].find((k) => params.has(k)) || 'today';
    mountNav(page, me);
    // Les pastilles du menu (les pages « À faire », « Projets » et « Demandes » les remplissent elles-mêmes)
    if (PID || !['today', 'projets', 'demandes'].includes(page)) teamLoad(sb, me).then(navCounts).catch(() => {});
    if (PID) startReview(liveAdapter(sb, PID, me));
    else if (page === 'portfolio') startPortfolio(pfLive(sb));
    else if (page === 'stats') startStats(stLive(sb));
    else if (page === 'bilan') startBilan(blLive(sb), me);
    else if (page === 'devis') startDevis(dvLive(sb), params.get('devis'), me);
    else if (page === 'demandes') startRequests(sb, me);
    else if (page === 'projets') startTeamProjects(sb, me);
    else if (page === 'taches') startTasks(sb, me);
    else if (page === 'calendrier') startCalendar(sb, me);
    else startToday(sb, me);
  }

  boot();
})();
