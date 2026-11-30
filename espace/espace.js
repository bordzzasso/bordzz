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
    const SRC = '../assets/video/projects/pagaille.mp4';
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
          versions: D.versions.map((v) => ({ n: v.n, note: v.note, at: v.at, ...resolveVideo(v.video) })),
          rounds: D.rounds.slice(),
          comments: JSON.parse(JSON.stringify(D.comments.filter((c) => role === 'client' || c.state === 'sent'))),
          members: [{ ...PEOPLE.client }],
        };
      },
      async addComment({ v, t, text, ink }) {
        if (role === 'client' && (!canClient() || v !== latestN())) throw new Error('Commentaires fermés sur cette version.');
        D.comments.push({ id: uid(), v, t, text, role, who: PEOPLE[role].name, email: PEOPLE[role].email,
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
      async newVersion(video, note) {
        const l = D.versions[D.versions.length - 1];
        D.versions.push({ n: l.n + 1, video: video || l.video, note: note || `Corrections du ${nth(Math.max(1, used()))} tour`, at: now() });
        D.approved = null;
        D.delivery = null;
        save();
      },
      async setContract(n) { D.roundsAllowed = n; save(); },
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
          sb.from('versions').select('n,note,video,created_at').eq('project_id', pid).order('n'),
          sb.from('rounds').select('n,version_n,sent_at,sent_by_email,sent_by_name').eq('project_id', pid).is('cancelled_at', null).order('n'),
          sb.from('comments').select('id,version_n,t,body,ink,role,state,round_n,resolved,author_email,author_name,created_at').eq('project_id', pid),
          sb.from('replies').select('id,comment_id,body,role,author_name,created_at').eq('project_id', pid).order('created_at'),
          sb.from('project_members').select('email,name').eq('project_id', pid).order('email'),
        ]);
        const proj = must(p);
        if (!proj) throw new Error('Projet introuvable, ou vous n\'y avez pas accès.');
        const replies = must(reps);
        const members = must(mems);
        if (me.role === 'client') {
          const mine = members.find((m) => m.email === me.email);
          if (mine && mine.name) me.name = mine.name;
        }
        return {
          title: proj.title,
          client: proj.client_name,
          roundsAllowed: proj.rounds_allowed,
          approved: proj.approved_version ? { v: proj.approved_version, at: proj.approved_at, by: { name: proj.approved_by_name, email: proj.approved_by_email } } : null,
          delivery: proj.delivery_url ? { url: proj.delivery_url, at: proj.delivered_at } : null,
          versions: must(vers).map((v) => ({ n: v.n, note: v.note, at: v.created_at, ...resolveVideo(v.video) })),
          rounds: must(rnds).map((r) => ({ n: r.n, v: r.version_n, at: r.sent_at, by: { name: r.sent_by_name, email: r.sent_by_email } })),
          comments: must(cmts).map((c) => ({
            id: c.id, v: c.version_n, t: Number(c.t), text: c.body, ink: c.ink, role: c.role, state: c.state, round: c.round_n,
            resolved: c.resolved, who: c.author_name, email: c.author_email, at: c.created_at,
            replies: replies.filter((r) => r.comment_id === c.id).map((r) => ({ who: r.author_name, role: r.role, text: r.body, at: r.created_at })),
          })),
          members,
        };
      },
      async addComment({ v, t, text, ink }) {
        must(await sb.from('comments').insert({
          project_id: pid, version_n: v, t, body: text, ink: ink && ink.length ? ink : null,
          role: me.role, state: me.role === 'team' ? 'sent' : 'draft',
        }));
      },
      async editComment(id, text) { must(await sb.from('comments').update({ body: text }).eq('id', id)); },
      async deleteComment(id) { must(await sb.from('comments').delete().eq('id', id)); },
      async sendRound(code) { return must(await sb.rpc('send_round', { p: pid, p_code: code })); },
      async approve(code) { return must(await sb.rpc('approve_version', { p: pid, p_code: code })); },
      async reply(id, text) { must(await sb.from('replies').insert({ comment_id: id, body: text })); },
      async setResolved(id, val) { must(await sb.from('comments').update({ resolved: val }).eq('id', id)); },
      async newVersion(video, note) { must(await sb.rpc('add_version', { p: pid, p_video: video, p_note: note })); },
      async setContract(n) { must(await sb.from('projects').update({ rounds_allowed: n }).eq('id', pid)); },
      async cancelRound(n) { must(await sb.rpc('cancel_round', { p: pid, p_n: n })); },
      async cancelApproval() { must(await sb.rpc('cancel_approval', { p: pid })); },
      async addMember(email, name) { must(await sb.from('project_members').insert({ project_id: pid, email: email.toLowerCase(), name })); },
      async removeMember(email) { must(await sb.from('project_members').delete().eq('project_id', pid).eq('email', email)); },
      async setCode(code) { must(await sb.rpc('set_project_code', { p: pid, p_code: code })); },
      async deleteProject() { must(await sb.from('projects').delete().eq('id', pid)); },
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

    let S = { title: '', client: '', roundsAllowed: 0, approved: null, versions: [], rounds: [], comments: [], members: [] };
    let curV = 0;
    let filter = 'all';
    let activeId = null;
    let editingId = null;
    let replyingId = null;
    let busy = false;
    const role = () => api.me.role;

    $('[data-demo]').hidden = !api.demo;
    $('[data-back]').hidden = api.demo;
    $$('[data-live-only]').forEach((b) => { b.hidden = api.demo; });

    /* ------------------------------ État dérivé ------------------------------ */
    const latest = () => S.versions[S.versions.length - 1] || null;
    const latestN = () => (latest() ? latest().n : 0);
    const version = (n) => S.versions.find((v) => v.n === n) || latest();
    const roundsUsed = () => S.rounds.length;
    const roundOn = (n) => S.rounds.find((r) => r.v === n);
    const drafts = () => S.comments.filter((c) => c.v === latestN() && c.state === 'draft');
    const ofVersion = (n) => S.comments.filter((c) => c.v === n).sort((a, b) => a.t - b.t || String(a.at).localeCompare(String(b.at)));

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
      const vw = video.videoWidth || 16;
      const vh = video.videoHeight || 9;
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
      ofVersion(curV).forEach((c) => {
        if (Math.abs(c.t - t) < 0.6 && (!near || Math.abs(c.t - t) < Math.abs(near.t - t))) near = c;
      });
      const id = near ? near.id : activeId;
      if (id !== lastActive) {
        lastActive = id;
        $$('.cmt', list).forEach((e) => e.classList.toggle('is-active', e.dataset.id === id));
        $$('.mark', marks).forEach((e) => e.classList.toggle('is-active', e.dataset.id === id));
      }
      if (shownInk && activeId) {
        const a = S.comments.find((c) => c.id === activeId);
        if (!a || Math.abs(a.t - t) > 1 / FPS + 0.01) { shownInk = null; drawInk(); }
      }
    }

    function goTo(c, scroll) {
      stage.classList.add('is-started');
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
      marks.replaceChildren(...(d ? ofVersion(curV) : []).map((c) => {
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
      const t = Math.round(video.currentTime * FPS) / FPS;
      const ok = await act(() => api.addComment({ v: curV, t, text, ink }));
      if (!ok) return;
      pendingInk = [];
      drawClear.hidden = true;
      setInkMode(false);
      composeText.value = '';
      const added = ofVersion(curV).filter((c) => Math.abs(c.t - t) < 0.001).pop();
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
      const done = await ask({
        title: `Valider la V${latestN()} ?`,
        text: `Vous validez la V${latestN()} comme version finale. On prépare les fichiers à télécharger.${k ? ` Vos ${plural(k, 'brouillon non envoyé', 'brouillons non envoyés')} seront effacés.` : ''}`,
        ok: 'Valider la version',
        signed: true,
        action: (code) => api.approve(code),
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
      vNote.disabled = on;
      manual.hidden = on;
      drop.classList.toggle('is-busy', on);
    }
    function resetDialog() {
      vFile.value = '';
      pick(null);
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
      if (job.upload) { try { await job.upload.abort(true); } catch (e) { /* rien */ } }
      if (job.guid && !api.demo) { try { await api.bunnyCancel(job.guid); } catch (e) { /* rien */ } }
    }
    async function uploadVersion(file, note) {
      const n = latestN() + 1;
      const job = { aborted: false, guid: null, upload: null };
      upJob = job;
      setBusy(true);
      try {
        if (api.demo) {
          // Démo : on simule l'envoi et la préparation (rien ne part)
          for (let i = 0; i <= 20 && !job.aborted; i += 1) { showUp(i / 20, `Envoi vers Bunny… ${i * 5} % (démo : rien ne part)`); await wait(70); }
          for (let i = 0; i <= 10 && !job.aborted; i += 1) { showUp(i / 10, `Bunny prépare la vidéo… ${i * 10} %`); await wait(90); }
          if (job.aborted) return;
          await api.newVersion('', note);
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
          await api.newVersion(t.guid, note);
        }
        vDlg.close('ok');
        toast(api.demo ? `V${n} en ligne (démo).` : `V${n} en ligne : le client est prévenu par mail.`, true);
        await refresh(false);
      } catch (e) {
        if (!job.aborted) {
          vErr.textContent = fr(e);
          upState.textContent = 'Envoi interrompu.';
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
      if (!v) { vErr.textContent = 'Choisissez la vidéo (ou collez un identifiant Bunny).'; return; }
      if (resolveVideo(v).missing && !/^[0-9a-f-]{30,40}$/i.test(v)) { vErr.textContent = 'Ce n\'est ni un identifiant Bunny, ni une adresse de vidéo.'; return; }
      const ok = await act(() => api.newVersion(v, note), 'Nouvelle version en ligne.');
      if (ok) { vDlg.close('ok'); await refresh(false); }
    });
    // Annuler (ou Échap) pendant un envoi : on demande avant de tout arrêter
    const confirmAbort = () => window.confirm('Interrompre l\'envoi ? La vidéo commencée sera supprimée de Bunny.');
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
      if (await act(() => api.deleteProject())) location.href = './';
    });
    $('[data-code-set]').addEventListener('click', async () => {
      const code = $('[data-code-new]').value.trim();
      if (code.length < 4) { toast('Le code doit faire au moins 4 caractères.'); return; }
      if (await act(() => api.setCode(code), 'Code changé. Pensez à le donner au client.')) $('[data-code-new]').value = '';
    });

    /* Versions, filtres */
    $('[data-version]').addEventListener('change', async (e) => {
      curV = Number(e.target.value);
      activeId = null;
      shownInk = null;
      pendingInk = [];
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
        a.rel = 'noopener';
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
      $('[data-deliver-note]').textContent = S.delivery
        ? `Livré le ${day(S.delivery.at)} à ${hour(S.delivery.at)} : le client a reçu le lien par mail et le retrouve dans son espace.`
        : 'Collez le lien des fichiers finaux (WeTransfer, Drive…) : le client le reçoit par mail et le retrouve dans son espace.';
    }
    deliverForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = deliverUrl.value.trim();
      if (!/^https?:\/\/[^\s<>"]+$/i.test(url)) { toast('Collez le lien complet, qui commence par https://'); deliverUrl.focus(); return; }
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
      if (!client) { renderTeamRound(); return; }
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
        : 'Mettez la vidéo en pause là où vous voulez un changement et écrivez-le. Rien ne part avant que vous cliquiez sur « Envoyer ».';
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
      const tcb = el('button', 'cmt__tc', toTC(c.t));
      tcb.type = 'button';
      tcb.setAttribute('aria-label', `Aller à ${toTC(c.t)}`);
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

    const form = $('[data-new-project]');
    form.hidden = !team;
    $('[data-pf-link]').hidden = !team;
    $('[data-stats-link]').hidden = !team;
    if (!team) return;
    const codeInput = $('[data-new-code]');
    const newCode = () => {
      const a = new Uint32Array(1);
      crypto.getRandomValues(a);
      return String(a[0] % 1000000).padStart(6, '0');
    };
    codeInput.value = newCode();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const members = String(fd.get('members') || '').split(/\n+/).map((line) => {
        const [mail, ...rest] = line.split(/[,;]/);
        return { email: (mail || '').trim().toLowerCase(), name: rest.join(' ').trim() };
      }).filter((m) => m.email);
      const bad = members.find((m) => !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(m.email));
      if (!members.length || bad) { toast(bad ? `Email invalide : ${bad.email}` : 'Ajoutez au moins un email du client.'); return; }
      const { data, error } = await sb.rpc('create_project', {
        p_title: String(fd.get('title')).trim(),
        p_client: String(fd.get('client')).trim(),
        p_rounds: Number(fd.get('rounds')),
        p_code: String(fd.get('code')).trim(),
        p_members: members,
      });
      if (error) { toast(fr(error)); return; }
      location.href = `?p=${data}`;
    });
  }

  /* ======================================================================
     PORTFOLIO DU SITE (équipe) : ajouter, modifier, retirer, réordonner les
     projets de bordzz.fr. Les fichiers passent par un dépôt temporaire
     (Supabase), puis la fonction « portfolio » les publie sur GitHub.
     ====================================================================== */
  const PF_CATS = { aftermovie: 'Aftermovie', clip: 'Clip', festival: 'Festival', concert: 'Concert', sport: 'Sport' };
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
        const path = `${crypto.randomUUID()}/${name}.${kind === 'image' ? 'jpg' : 'mp4'}`;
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
            metadata: { bucketName: 'portfolio-inbox', objectName: path, contentType: kind === 'image' ? 'image/jpeg' : 'video/mp4', cacheControl: '60' },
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
        videos: p.videos.map((v) => ({ title: v.title || '', src: v.src, poster: v.poster ?? null })) };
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
          p.videos.forEach((v, j) => { if (t.videos[j]) v._thumb = t.videos[j]; });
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
      t.append(el('b', '', p.title), el('small', '', `${PF_CATS[p.category] || p.category} · ${p.year}${p.videos.length > 1 ? ` · carrousel de ${p.videos.length} vidéos` : ''}${p.preview ? '' : ' · sans aperçu animé'}`));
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
        const thumbs = draft.map((p) => ({ title: p.title, cover: p._thumb, videos: p.videos.map((v) => v._thumb) }));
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
    let ed = null;
    let editing = -1;
    let working = false;
    const urls = [];
    const objUrl = (f) => { const u = URL.createObjectURL(f); urls.push(u); return u; };

    // La source jouable d'une vidéo de l'éditeur (fichier choisi, ou vidéo déjà sur le site)
    const playSrc = (v) => (v.file ? (v.url || (v.url = objUrl(v.file))) : (!v.link && pfIsPath(v.src) ? `../${v.src}` : null));

    function refreshCover(firstChanged) {
      const v0 = ed.videos[0];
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
      if (multi) {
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
      vidList.replaceChildren(...ed.videos.map(videoRow));
      $('[data-pfe-addvid]').textContent = ed.videos.length > 1 ? '+ Ajouter une vidéo au carrousel' : '+ Ajouter une 2e vidéo (carrousel)';
      if (firstChanged) refreshCover(true);
    }

    function openEditor(index) {
      editing = index;
      const p = index >= 0 ? draft[index] : null;
      ed = p
        ? { id: p.id, _key: p._key, title: p.title, category: p.category, year: p.year, cover: p.cover, preview: p.preview, _thumb: p._thumb,
          videos: p.videos.map((v) => ({ title: v.title, src: v.src, poster: v.poster, posterThumb: v._thumb, file: null, link: '' })) }
        : { _key: uid(), title: '', category: 'aftermovie', year: String(new Date().getFullYear()), cover: null, preview: null, videos: [{ title: '', src: null, poster: null, file: null, link: '' }] };
      $('[data-pfe-title]').textContent = p ? `Modifier « ${p.title} »` : 'Nouveau projet';
      nameIn.value = ed.title;
      catIn.value = ed.category;
      yearIn.value = ed.year;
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
      const wasSingle = ed.videos.length === 1;
      ed.videos.push({ title: '', src: null, poster: null, file: null, link: '' });
      if (wasSingle && !ed.videos[0].title) ed.videos[0].title = '';
      renderVideos(false);
    });
    coverFileIn.addEventListener('change', () => {
      const f = coverFileIn.files && coverFileIn.files[0];
      ed.coverFile = f || null;
      refreshCover(false);
    });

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
      const multi = ed.videos.length > 1;
      const bad = (m) => { errEl.textContent = m; };
      if (!ed.title) return bad('Il faut un titre.');
      if (!/^(19|20)\d{2}$/.test(ed.year)) return bad('L\'année doit s\'écrire sur 4 chiffres, ex. 2027.');
      for (let j = 0; j < ed.videos.length; j += 1) {
        const v = ed.videos[j];
        if (!v.file && !v.link && !v.src) return bad(multi ? `Il manque la vidéo ${j + 1}.` : 'Il manque la vidéo.');
        if (multi && !String(v.title || '').trim()) return bad(`Donnez un titre à la vidéo ${j + 1} : il s'affiche dans le carrousel.`);
      }
      const v0 = ed.videos[0];
      const v0Link = v0.link || (!v0.file && PF_LINK.test(v0.src || '') ? v0.src : '');
      // Nouvelle vignette (et nouvel aperçu) : projet sans vignette, image choisie, ou nouvelle première vidéo
      const coverNeeded = !ed.cover || (!v0Link && (cover.dirty || !!v0.file)) || (!!v0Link && !!ed.coverFile);
      if (v0Link && !ed.coverFile && !ed.cover) return bad('La première vidéo est un lien : choisissez une image pour la vignette.');
      if (!v0Link && coverNeeded && !cover.playable) return bad('Pour fabriquer la vignette, choisissez de nouveau le fichier de la première vidéo.');

      working = true;
      okBtn.disabled = true;
      dlg.classList.add('is-working');
      try {
        const out = { id: ed.id, _key: ed._key, title: ed.title, category: ed.category, year: ed.year, cover: ed.cover, preview: ed.preview, _thumb: ed._thumb, videos: [] };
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
        // 2. La vignette du projet et l'aperçu animé
        if (coverNeeded) {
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

  async function boot() {
    // Essai du portfolio sur l'ordinateur, sans compte ni envoi
    if (params.has('portfolio') && params.has('mock') && /^(127\.0\.0\.1|localhost)$/.test(location.hostname)) {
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
      startStats(stMock());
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
      await sb.auth.signOut();
      location.href = './';
    }));
    const me = await whoami(sb, session);
    if (me.needsMfa) { startMfa(sb); return; }
    if (PID) startReview(liveAdapter(sb, PID, me));
    else if (params.has('portfolio') && me.role === 'team') startPortfolio(pfLive(sb));
    else if (params.has('stats') && me.role === 'team') startStats(stLive(sb));
    else startHub(sb, me);
  }

  boot();
})();
