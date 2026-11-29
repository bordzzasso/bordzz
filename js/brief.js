/* ==========================================================================
   BORDZZ — Brief : le formulaire « Lancer un projet »
   - un bouton reste à l'écran pendant le défilement (.fab) ;
   - six étapes : projet, date, livrables, budget, vous, récap ;
   - le brouillon est gardé dans le navigateur (on peut fermer et revenir) ;
   - projets comparables, disponibilités et estimation de prix si
     js/config.js les renseigne ;
   - envoi : par la messagerie du visiteur, ou en ligne si un « endpoint »
     est réglé dans js/config.js.
   Liens directs : bordzz.fr/#brief, ou #brief-clip pour présélectionner.
   ========================================================================== */
(() => {
  'use strict';

  const C = window.BZ_CONFIG || {};
  const CB = C.brief || {};
  const $ = (s, c = document) => c.querySelector(s);
  const $$ = (s, c = document) => Array.from(c.querySelectorAll(s));
  const root = document.documentElement;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const wrap = $('[data-brief]');
  const form = wrap && $('[data-brief-form]', wrap);
  const fab = $('.fab');
  if (!wrap || !form) return;

  const MAIL = C.email || 'bordzz.asso@gmail.com';
  const KEY = 'bz-brief-v1';
  const FPS = 25;
  const pad = (n) => String(n).padStart(2, '0');
  const toTC = (f) => {
    const s = Math.floor(f / FPS);
    return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(Math.floor(f) % FPS)}`;
  };
  const track = (name, detail = {}) => window.dispatchEvent(new CustomEvent('bz:track', { detail: { name, ...detail } }));

  const steps = $$('[data-step]', form);
  const prog = $$('[data-brief-prog] li', wrap);
  const body = $('[data-brief-body]', wrap);
  const live = $('[data-brief-live]', wrap);
  const btnNext = $('[data-brief-next]', wrap);
  const btnPrev = $('[data-brief-prev]', wrap);
  const savedEl = $('[data-brief-saved]', wrap);
  const tcEl = $('[data-brief-tc]', wrap);
  const done = $('[data-brief-done]', wrap);
  const LAST = steps.length - 1;
  const TITLES = ['Le projet', 'La date', 'Les livrables', 'Le budget', 'Vous', 'Le récap'];

  let cur = 0;
  let isOpen = false;
  let sent = false;
  let lastFocus = null;

  /* ------------------------------------------------------------------
     Budgets (réglés dans js/config.js)
     ------------------------------------------------------------------ */
  const budgets = Array.isArray(CB.budgets) && CB.budgets.length
    ? CB.budgets
    : ['Moins de 300 €', '300 à 800 €', '800 à 1 500 €', 'Plus de 1 500 €', 'Je ne sais pas encore'];
  const budgetBox = $('[data-brief-budgets]', wrap);
  if (budgetBox) {
    budgetBox.replaceChildren(...budgets.map((b) => {
      const l = document.createElement('label');
      l.className = 'opt';
      const i = document.createElement('input');
      i.type = 'radio'; i.name = 'budget'; i.value = b;
      const s = document.createElement('span');
      s.textContent = b;
      l.append(i, s);
      return l;
    }));
  }

  /* ------------------------------------------------------------------
     Lire / écrire les réponses
     ------------------------------------------------------------------ */
  function read() {
    const fd = new FormData(form);
    const g = (k) => String(fd.get(k) || '').trim();
    return {
      type: g('type'), nom_projet: g('nom_projet'),
      date: g('date'), date_flou: fd.get('date_flou') === '1', duree: g('duree'), lieu: g('lieu'),
      livrables: fd.getAll('livrables').map(String), delai: g('delai'),
      budget: g('budget'),
      nom: g('nom'), structure: g('structure'), email: g('email'), tel: g('tel'), source: g('source'), message: g('message'),
    };
  }

  function write(d) {
    if (!d) return;
    $$('input, textarea', form).forEach((el) => {
      const v = d[el.name];
      if (v === undefined) return;
      if (el.type === 'radio') el.checked = el.value === v;
      else if (el.type === 'checkbox') el.checked = Array.isArray(v) ? v.includes(el.value) : !!v;
      else el.value = v;
    });
  }

  // Le texte affiché d'une option (ce que le visiteur a lu)
  function labelOf(name, value) {
    const el = $$(`input[name="${name}"]`, form).find((i) => i.value === value);
    return el && el.nextElementSibling ? el.nextElementSibling.textContent.trim() : value;
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(`${iso}T12:00:00`);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }

  /* ------------------------------------------------------------------
     Brouillon
     ------------------------------------------------------------------ */
  let saveTimer = 0;
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify({ d: read(), step: cur, sent })); } catch (e) { return; }
    if (!savedEl) return;
    savedEl.classList.add('is-on');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => savedEl.classList.remove('is-on'), 1400);
  }
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!s || s.sent) return;
      write(s.d);
      cur = Math.min(LAST, Math.max(0, Number(s.step) || 0));
    } catch (e) { /* rien */ }
  }
  function reset() {
    form.reset();
    try { localStorage.removeItem(KEY); } catch (e) { /* rien */ }
    sent = false;
    cur = 0;
    refresh();
    go(0);
  }

  /* ------------------------------------------------------------------
     Vérifications, étape par étape
     ------------------------------------------------------------------ */
  const RULES = [
    (d) => (d.type ? '' : 'Choisissez le type de projet.'),
    (d) => (d.date || d.date_flou ? '' : 'Indiquez une date, ou cochez « Pas encore de date ».'),
    (d) => (d.livrables.length ? '' : 'Choisissez au moins une chose à recevoir.'),
    (d) => (d.budget ? '' : 'Choisissez une fourchette, même « Je ne sais pas encore ».'),
    (d) => {
      if (!d.nom) return 'Indiquez votre nom.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.email)) return 'Indiquez un email valide : c\'est là qu\'on vous répond.';
      return '';
    },
    () => '',
  ];
  const FIRST_INVALID = [
    () => $('input[name="type"]', form),
    () => $('input[name="date"]', form),
    () => $('input[name="livrables"]', form),
    () => $('input[name="budget"]', form),
    (d) => (!d.nom ? $('input[name="nom"]', form) : $('input[name="email"]', form)),
  ];

  function check(i) {
    const d = read();
    const msg = RULES[i] ? RULES[i](d) : '';
    const err = $('[data-err]', steps[i]);
    if (err) err.textContent = msg;
    if (msg && FIRST_INVALID[i]) {
      const el = FIRST_INVALID[i](d);
      if (el) el.focus();
    }
    return !msg;
  }

  /* ------------------------------------------------------------------
     Navigation
     ------------------------------------------------------------------ */
  function go(i, quiet = false) {
    cur = Math.min(LAST, Math.max(0, i));
    done.hidden = true;
    steps.forEach((s, k) => { s.hidden = k !== cur; });
    prog.forEach((li, k) => {
      li.classList.toggle('is-done', k < cur);
      li.classList.toggle('is-cur', k === cur);
    });
    btnPrev.hidden = cur === 0;
    btnNext.hidden = false;
    $('.btn__label', btnNext).textContent = cur === LAST ? 'Envoyer le brief' : 'Suivant';
    if (cur === LAST) renderRecap();
    if (cur === 1) renderDateNote();
    if (cur === 3) renderEstimate();
    if (live) live.textContent = `Étape ${cur + 1} sur ${steps.length} : ${TITLES[cur] || ''}`;
    body.scrollTop = 0;
    if (!quiet) {
      const q = $('.brief__q', steps[cur]);
      if (q) q.focus({ preventScroll: true });
      save();
      track('brief-step', { step: cur + 1 });
    }
  }

  btnPrev.addEventListener('click', () => go(cur - 1));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!done.hidden) return;
    if (cur < LAST) {
      if (check(cur)) go(cur + 1);
      return;
    }
    // Récap : on revérifie tout avant d'envoyer
    for (let i = 0; i < LAST; i += 1) {
      if (!RULES[i](read())) continue;
      go(i);
      check(i);
      return;
    }
    send();
  });

  // Entrée dans un champ texte = étape suivante (sauf dans le message libre)
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.tagName === 'TEXTAREA' || e.target.type === 'radio' || e.target.type === 'checkbox') return;
    if (e.target.tagName === 'INPUT') {
      e.preventDefault();
      form.requestSubmit ? form.requestSubmit(btnNext) : btnNext.click();
    }
  });

  form.addEventListener('input', () => {
    const err = $('[data-err]', steps[cur]);
    if (err && err.textContent && RULES[cur] && !RULES[cur](read())) err.textContent = '';
    save();
  });
  form.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'type') renderRefs(t.value);
    if (t.name === 'date' && t.value) { const f = $('input[name="date_flou"]', form); if (f) f.checked = false; }
    if (t.name === 'date_flou' && t.checked) { const dt = $('input[name="date"]', form); if (dt) dt.value = ''; }
    if (t.name === 'date' || t.name === 'date_flou') renderDateNote();
    if (cur === 3) renderEstimate();
  });

  /* ------------------------------------------------------------------
     Projets comparables (pris dans la liste des projets de la page)
     ------------------------------------------------------------------ */
  const REF_CATS = {
    aftermovie: ['aftermovie', 'festival'],
    festival: ['festival', 'aftermovie'],
    clip: ['clip'],
    concert: ['concert'],
    sport: ['sport'],
  };
  const refsBox = $('[data-brief-refs]', wrap);
  const refsList = $('[data-brief-refs-list]', wrap);

  function renderRefs(type) {
    if (!refsBox || !refsList) return;
    const cats = REF_CATS[type] || [];
    const found = $$('.projects .project')
      .filter((li) => cats.includes(li.dataset.category))
      .sort((a, b) => cats.indexOf(a.dataset.category) - cats.indexOf(b.dataset.category))
      .slice(0, 3);
    refsBox.hidden = !found.length;
    refsList.replaceChildren(...found.map((li) => {
      const link = $('.project__link', li);
      const media = $('.project__media video, .project__media img', li);
      const poster = media ? (media.getAttribute('poster') || media.getAttribute('src') || '') : '';
      const title = ($('.project__title', li) || link).textContent.replace(/\s+/g, ' ').trim();
      const item = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'brief__ref';
      b.dataset.cursor = 'Lecture';
      if (poster && !/\.(mp4|webm|mov)$/i.test(poster)) {
        const img = document.createElement('img');
        img.src = poster; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
        b.appendChild(img);
      }
      const cap = document.createElement('span');
      cap.textContent = title;
      b.appendChild(cap);
      b.setAttribute('aria-label', `Voir ${title}`);
      b.addEventListener('click', () => { if (link) link.click(); });
      item.appendChild(b);
      return item;
    }));
  }

  /* ------------------------------------------------------------------
     Disponibilités (js/config.js → dispo)
     ------------------------------------------------------------------ */
  const dispo = C.dispo || {};
  const busy = new Set(Array.isArray(dispo.complet) ? dispo.complet : []);
  const fabNote = $('[data-brief-dispo]');
  if (fabNote && dispo.message) {
    fabNote.textContent = dispo.message;
    fabNote.hidden = false;
  }
  const dateNote = $('[data-brief-date-note]', wrap);
  function renderDateNote() {
    if (!dateNote) return;
    const d = read();
    let msg = '';
    if (d.date && busy.has(d.date)) msg = 'Ce jour-là, on est déjà pris. Envoyez quand même : on voit ensemble si on peut s\'organiser.';
    else if (d.date) {
      const days = Math.round((new Date(`${d.date}T12:00:00`) - new Date()) / 86400000);
      if (days < 0) msg = 'Cette date est déjà passée : vérifiez-la.';
      else if (days < 7) msg = 'C\'est très bientôt : on fera au mieux, et on vous répond vite.';
    } else if (dispo.message) msg = dispo.message;
    dateNote.textContent = msg;
    dateNote.hidden = !msg;
  }

  /* ------------------------------------------------------------------
     Estimation (js/config.js → tarifs). Sans tarifs, rien ne s'affiche.
     ------------------------------------------------------------------ */
  const T = C.tarifs;
  const round10 = (n) => Math.round(n / 10) * 10;
  const euros = (n) => `${round10(n).toLocaleString('fr-FR')} €`;

  function estimate(d) {
    if (!T || !T.base || !d.type) return null;
    const base = T.base[d.type] || T.base.autre;
    if (!Array.isArray(base)) return null;
    const k = (T.duree && T.duree[d.duree]) || 1;
    let min = base[0] * k;
    let max = base[1] * k;
    d.livrables.forEach((l) => {
      if (l === d.type) return; // le film principal est déjà compris
      const add = T.livrables && T.livrables[l];
      if (add) { min += add; max += add; }
    });
    const u = T.delai && T.delai[d.delai];
    if (u) { min *= 1 + u; max *= 1 + u; }
    return [min, max];
  }

  const estBox = $('[data-brief-est]', wrap);
  function renderEstimate() {
    if (!estBox) return;
    const e = estimate(read());
    estBox.hidden = !e;
    if (!e) return;
    estBox.innerHTML = '';
    const lab = document.createElement('span');
    lab.textContent = 'Estimation indicative';
    const val = document.createElement('b');
    val.textContent = `${euros(e[0])} – ${euros(e[1])}`;
    const note = document.createElement('small');
    note.textContent = 'Selon vos réponses. Le devis précis vient après un échange.';
    estBox.append(lab, val, note);
  }

  /* ------------------------------------------------------------------
     Récap
     ------------------------------------------------------------------ */
  function sections(d) {
    const e = estimate(d);
    return [
      { step: 0, title: 'Le projet', rows: [['Type', labelOf('type', d.type)], ['Événement / artiste', d.nom_projet]] },
      { step: 1, title: 'Quand et où', rows: [['Date', d.date_flou ? 'Pas encore de date' : fmtDate(d.date)], ['Sur place', d.duree ? labelOf('duree', d.duree) : ''], ['Lieu', d.lieu]] },
      { step: 2, title: 'À recevoir', rows: [['Livrables', d.livrables.map((l) => labelOf('livrables', l)).join(', ')], ['Pour quand', d.delai ? labelOf('delai', d.delai) : '']] },
      { step: 3, title: 'Budget', rows: [['Fourchette', d.budget], ['Estimation du site', e ? `${euros(e[0])} – ${euros(e[1])}` : '']] },
      { step: 4, title: 'Vous', rows: [['Nom', d.nom], ['Structure', d.structure], ['Email', d.email], ['Téléphone', d.tel], ['Nous a connus', d.source ? labelOf('source', d.source) : ''], ['Message', d.message]] },
    ];
  }

  function renderRecap() {
    const box = $('[data-brief-recap]', wrap);
    if (!box) return;
    const d = read();
    box.replaceChildren(...sections(d).map((s) => {
      const sec = document.createElement('section');
      sec.className = 'recap';
      const h = document.createElement('h4');
      h.textContent = s.title;
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'brief__link';
      edit.textContent = 'Modifier';
      edit.setAttribute('aria-label', `Modifier : ${s.title}`);
      edit.addEventListener('click', () => go(s.step));
      h.appendChild(edit);
      const dl = document.createElement('dl');
      s.rows.filter((r) => r[1]).forEach(([k, v]) => {
        const dt = document.createElement('dt');
        dt.textContent = k;
        const dd = document.createElement('dd');
        dd.textContent = v;
        dl.append(dt, dd);
      });
      sec.append(h, dl);
      return sec;
    }));
  }

  /* ------------------------------------------------------------------
     Envoi
     ------------------------------------------------------------------ */
  function subject(d) {
    const bits = ['Brief', labelOf('type', d.type)];
    if (d.nom_projet) bits.push(d.nom_projet);
    if (d.date && !d.date_flou) bits.push(new Date(`${d.date}T12:00:00`).toLocaleDateString('fr-FR'));
    return bits.join(' — ');
  }

  function text(d) {
    const out = [`Brief BORDZZ — ${labelOf('type', d.type)}`, '------------------------------'];
    sections(d).forEach((s) => {
      const rows = s.rows.filter((r) => r[1]);
      if (!rows.length) return;
      out.push('', s.title.toUpperCase());
      rows.forEach(([k, v]) => out.push(`${k} : ${v}`));
    });
    out.push('', '------------------------------', 'Envoyé depuis bordzz.fr');
    return out.join('\r\n');
  }

  const mailLink = $('[data-brief-mail]', wrap);
  function mailtoUrl(d) {
    return `mailto:${MAIL}?subject=${encodeURIComponent(subject(d))}&body=${encodeURIComponent(text(d))}`;
  }

  function showDone(mode) {
    const d = read();
    sent = true;
    save();
    steps.forEach((s) => { s.hidden = true; });
    done.hidden = false;
    btnNext.hidden = true;
    btnPrev.hidden = true;
    prog.forEach((li) => { li.classList.add('is-done'); li.classList.remove('is-cur'); });
    const title = $('[data-brief-done-title]', wrap);
    const p = $('[data-brief-done-text]', wrap);
    if (mode === 'sent') {
      title.textContent = 'Brief envoyé.';
      p.textContent = CB.reponse ? `Merci ${d.nom.split(' ')[0]}. On vous répond ${CB.reponse}, à ${d.email}.` : `Merci ${d.nom.split(' ')[0]}. On vous répond à ${d.email}.`;
      if (mailLink) mailLink.hidden = true;
    } else {
      title.textContent = 'C\'est presque dans la boîte.';
      p.textContent = `Votre messagerie s'est ouverte avec le brief prêt à partir : il ne reste qu'à l'envoyer à ${MAIL}. Si rien ne s'est ouvert, copiez le brief et collez-le dans un mail.`;
      if (mailLink) { mailLink.hidden = false; mailLink.href = mailtoUrl(d); }
    }
    if (live) live.textContent = title.textContent;
    title.focus({ preventScroll: true });
    track('brief-sent', { mode, type: d.type });
  }

  async function send() {
    const d = read();
    if (CB.endpoint) {
      btnNext.disabled = true;
      try {
        const r = await fetch(CB.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ ...d, _subject: subject(d), texte: text(d) }),
        });
        if (!r.ok) throw new Error(String(r.status));
        btnNext.disabled = false;
        showDone('sent');
        return;
      } catch (e) {
        btnNext.disabled = false; // l'envoi en ligne a échoué : on passe par la messagerie
      }
    }
    window.location.href = mailtoUrl(d);
    showDone('mail');
  }

  const copyBtn = $('[data-brief-copy]', wrap);
  if (copyBtn) {
    copyBtn.dataset.label = copyBtn.textContent;
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text(read()));
        copyBtn.textContent = 'Copié ✓';
      } catch (e) {
        copyBtn.textContent = 'Copie impossible';
      }
      setTimeout(() => { copyBtn.textContent = copyBtn.dataset.label; }, 1800);
    });
  }
  const newBtn = $('[data-brief-new]', wrap);
  if (newBtn) newBtn.addEventListener('click', reset);
  const resetBtn = $('[data-brief-reset]', wrap);
  if (resetBtn) resetBtn.addEventListener('click', () => { if (window.confirm('Effacer toutes vos réponses ?')) reset(); });

  /* ------------------------------------------------------------------
     Ouvrir / fermer
     ------------------------------------------------------------------ */
  // Tout le reste de la page devient inactif pendant le brief (sauf le lecteur vidéo, qu'on peut ouvrir depuis le brief)
  const others = () => Array.from(document.body.children).filter((el) => el !== wrap && !el.matches('dialog, .cursor, script, svg'));

  let tcStart = 0;
  let tcRaf = 0;
  function tick(t) {
    if (!isOpen) return;
    if (!tcStart) tcStart = t;
    if (tcEl) tcEl.textContent = toTC(((t - tcStart) / 1000) * FPS);
    tcRaf = requestAnimationFrame(tick);
  }

  function refresh() {
    const d = read();
    renderRefs(d.type);
    renderDateNote();
    renderEstimate();
  }

  function open(from, preset) {
    if (isOpen) return;
    isOpen = true;
    lastFocus = from || document.activeElement;
    if (preset) {
      // #brief-clip, #brief-sport… : le type est présélectionné (sans écraser un choix déjà fait)
      const r = $$('input[name="type"]', form).find((i) => i.value === preset);
      if (r && !read().type) r.checked = true;
    }
    wrap.hidden = false;
    root.classList.add('brief-open');
    others().forEach((el) => { el.inert = true; });
    refresh();
    sent = false; // un brief déjà envoyé : on rouvre sur le récap, prêt à renvoyer ou à recommencer
    go(cur, true);
    requestAnimationFrame(() => {
      wrap.classList.add('is-open');
      const q = $('.brief__q', steps[cur]);
      if (q) q.focus({ preventScroll: true });
    });
    if (!reduced) { tcStart = 0; tcRaf = requestAnimationFrame(tick); }
    track('brief-open');
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    cancelAnimationFrame(tcRaf);
    wrap.classList.remove('is-open');
    root.classList.remove('brief-open');
    others().forEach((el) => { el.inert = false; });
    setTimeout(() => { if (!isOpen) wrap.hidden = true; }, reduced ? 0 : 650);
    if (/^#brief/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-brief-open]');
    if (t) {
      e.preventDefault();
      open(t);
      return;
    }
    if (e.target.closest('[data-brief-close]')) close();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen) return;
    if (document.querySelector('dialog[open]')) return; // le lecteur vidéo se ferme d'abord
    close();
  });

  function fromHash() {
    const m = location.hash.match(/^#brief(?:-([a-z]+))?$/);
    if (m) open(null, m[1]);
  }
  window.addEventListener('hashchange', fromHash);

  /* ------------------------------------------------------------------
     Démarrage
     ------------------------------------------------------------------ */
  load();
  go(cur, true);
  if (fab) fab.hidden = false;
  fromHash();
})();
