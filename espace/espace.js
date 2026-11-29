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

  const C = window.BZ_CONFIG || {};
  const E = C.espace || {};
  const MAIL = C.email || 'bordzz.asso@gmail.com';
  const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/dist/umd/supabase.js';
  const HLS_JS = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.min.js';
  const TUS_JS = 'https://cdn.jsdelivr.net/npm/tus-js-client@4.3.1/dist/tus.min.js';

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
     DÉMARRAGE
     ====================================================================== */
  async function whoami(sb, session) {
    const email = String(session.user.email || '').toLowerCase();
    const me = { email, name: email.split('@')[0], role: 'client' };
    const { data } = await sb.from('team').select('email,name');
    const row = (data || []).find((t) => t.email === email);
    if (row) { me.role = 'team'; me.name = row.name; }
    return me;
  }

  async function boot() {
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
    if (PID) startReview(liveAdapter(sb, PID, me));
    else startHub(sb, me);
  }

  boot();
})();
