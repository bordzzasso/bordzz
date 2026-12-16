/* ==========================================================================
   BORDZZ [PRODUCTION] — interactions
   Aucune dépendance. Tout est désactivé proprement si l'utilisateur
   demande moins d'animations (prefers-reduced-motion).
   ========================================================================== */
(() => {
  'use strict';

  const $ = (s, c = document) => c.querySelector(s);
  const $$ = (s, c = document) => Array.from(c.querySelectorAll(s));
  const root = document.documentElement;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  // Connexion lente ou « économie de données » : pas de vidéo lancée d'office (images fixes à la place)
  const conn = navigator.connection;
  const saveData = !!(conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || '')));
  if (saveData) document.documentElement.classList.add('save-data');
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const pad = (n, l = 2) => String(n).padStart(l, '0');
  // Langue de la page : index.html (fr) ou en.html (en, fabriquée par tools/build-en.mjs)
  const EN = root.lang === 'en';
  const tr = (fr, en) => (EN ? en : fr);

  const FPS = 25;
  const toTC = (frames) => {
    const total = Math.max(0, Math.floor(frames));
    const s = Math.floor(total / FPS);
    return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(total % FPS)}`;
  };

  /* ------------------------------------------------------------------
     Défilement : celui du système (fluide, 120 Hz, inertie native).
     Les effets liés à la position (hero, pellicule, logo du footer) passent
     par les « scroll-driven animations » CSS quand le navigateur les connaît :
     ils sont alors calés image par image sur le défilement. Sinon, repli en JS.
     ------------------------------------------------------------------ */
  const sda = !reduced && !!(window.CSS && CSS.supports && CSS.supports('animation-timeline: view()'));

  /* ------------------------------------------------------------------
     Titres découpés en mots (ils montent un à un à l'apparition)
     ------------------------------------------------------------------ */
  function splitWords(el) {
    let i = 0;
    const walk = (node) => {
      Array.from(node.childNodes).forEach((n) => {
        if (n.nodeType === 3) {
          const frag = document.createDocumentFragment();
          n.textContent.split(/([ \t\n]+)/).forEach((part) => {
            if (!part) return;
            if (/^[ \t\n]+$/.test(part)) { frag.appendChild(document.createTextNode(' ')); return; }
            const mask = document.createElement('span');
            mask.className = 'w-mask';
            const inner = document.createElement('span');
            inner.className = 'w-in';
            inner.style.setProperty('--wi', i++);
            inner.textContent = part;
            mask.appendChild(inner);
            frag.appendChild(mask);
          });
          n.replaceWith(frag);
        } else if (n.nodeType === 1 && n.tagName !== 'BR') {
          walk(n);
        }
      });
    };
    walk(el);
  }
  if (!reduced) $$('[data-split]').forEach(splitWords);

  /* ------------------------------------------------------------------
     Texte « brouillé » façon terminal
     ------------------------------------------------------------------ */
  const GLYPHS = '/\\_<>[]#=+*-01ZXBRD';
  function scramble(el) {
    if (reduced || !el) return;
    if (el.dataset.final === undefined) el.dataset.final = el.textContent;
    const final = el.dataset.final;
    cancelAnimationFrame(el._scrambleRaf);
    const len = final.length;
    const end = len * 1.5 + 6;
    let frame = 0;
    const tick = () => {
      frame += 1;
      let out = '';
      for (let i = 0; i < len; i++) {
        const ch = final[i];
        out += ch === ' ' || frame > i * 1.5 + 6 ? ch : GLYPHS[(Math.random() * GLYPHS.length) | 0];
      }
      el.textContent = out;
      if (frame <= end) el._scrambleRaf = requestAnimationFrame(tick);
      else el.textContent = final;
    };
    tick();
  }

  /* ------------------------------------------------------------------
     Hero : préparation (avant l'apparition) puis lecture
     ------------------------------------------------------------------ */
  const hero = $('.hero');
  const typeEl = $('[data-type]');
  const typeText = typeEl ? typeEl.textContent.trim() : '';
  const rings = $$('.hero .le__rings ellipse');

  if (!reduced) {
    if (typeEl) typeEl.textContent = '';
    rings.forEach((el) => {
      const len = el.getTotalLength();
      el.style.strokeDasharray = len;
      el.style.strokeDashoffset = len;
    });
  }

  function playHero() {
    if (reduced) return;
    rings.forEach((el, i) => {
      el.style.transition = `stroke-dashoffset 1.8s cubic-bezier(.2,.7,.1,1) ${0.1 + i * 0.12}s`;
      el.style.strokeDashoffset = 0;
    });
    if (typeEl) {
      let i = 0;
      const step = () => {
        i += 1;
        typeEl.textContent = typeText.slice(0, i);
        if (i < typeText.length) setTimeout(step, 30 + Math.random() * 55);
      };
      setTimeout(step, 550);
    }
  }

  let started = false;
  function start() {
    if (started) return;
    started = true;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        root.classList.add('is-ready');
        playHero();
      });
    });
  }

  /* ------------------------------------------------------------------
     Intro : compte à rebours d'amorce (3, 2, 1)
     ------------------------------------------------------------------ */
  const intro = $('.intro');
  if (intro && !root.classList.contains('intro-seen')) {
    const num = $('.intro__num', intro);
    let n = 3;
    const show = () => {
      num.textContent = n;
      num.classList.remove('flash');
      void num.offsetWidth;
      num.classList.add('flash');
    };
    const finish = () => {
      clearInterval(timer);
      if (intro.classList.contains('is-done')) return;
      intro.classList.add('is-done');
      try { sessionStorage.setItem('bz-intro', '1'); } catch (e) { /* navigation privée */ }
      setTimeout(start, 200);
      setTimeout(() => intro.remove(), 1200);
    };
    const timer = setInterval(() => {
      n -= 1;
      if (n < 1) finish();
      else show();
    }, 650);
    show();
    intro.addEventListener('click', finish);
    window.addEventListener('keydown', finish, { once: true });
  } else {
    if (intro) intro.remove();
    start();
  }

  /* ------------------------------------------------------------------
     Vidéo de fond + bouton pause
     ------------------------------------------------------------------ */
  // (page d'un projet sans aperçu animé : .hero__video est une image fixe, rien à lancer)
  const video = $('video.hero__video');
  const toggle = $('[data-video-toggle]');
  const recLabel = $('[data-rec-label]');
  let heroPaused = false;
  let heroVisible = true;
  let playerOpen = false;

  const canPlay = () => heroVisible && !heroPaused && !playerOpen;
  const syncVideo = () => {
    if (!video) return;
    if (canPlay()) video.play().catch(() => {});
    else video.pause();
  };

  function setPaused(p) {
    heroPaused = p;
    hero.classList.toggle('is-paused', p);
    syncVideo();
    if (toggle) {
      $('[data-toggle-label]', toggle).textContent = p ? tr('Lecture', 'Play') : 'Pause';
      $('[data-toggle-icon]', toggle).textContent = p ? '▶' : '❚❚';
    }
    if (recLabel) recLabel.textContent = p ? 'PAUSE' : 'REC';
  }
  if (toggle) toggle.addEventListener('click', () => setPaused(!heroPaused));
  if ((reduced || saveData) && video) {
    // Image fixe : la vidéo ne se charge que si le visiteur appuie sur « Lecture »
    video.removeAttribute('autoplay');
    setPaused(true);
  } else if (video) {
    video.preload = 'auto';
  }

  if (hero) {
    new IntersectionObserver(([entry]) => {
      heroVisible = entry.isIntersecting;
      hero.classList.toggle('is-offscreen', !heroVisible);
      syncVideo();
    }).observe(hero);
  }

  /* ------------------------------------------------------------------
     Apparitions au scroll
     ------------------------------------------------------------------ */
  const io = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const el = entry.target;
      el.classList.add('is-in');
      $$('[data-scramble-in]', el).forEach(scramble);
      io.unobserve(el);
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
  $$('[data-reveal]').forEach((el) => io.observe(el));

  $$('[data-hover-scramble]').forEach((el) => {
    el.addEventListener('pointerenter', () => scramble($('[data-scramble]', el)));
  });
  $$('.frame').forEach((el) => {
    el.addEventListener('pointerenter', () => scramble($('[data-scramble]', el)));
  });

  /* ------------------------------------------------------------------
     Manifeste : les mots s'allument au fil du scroll
     ------------------------------------------------------------------ */
  const mani = $('[data-words]');
  let words = [];
  let litCount = -1;
  if (mani && !reduced) {
    const text = mani.textContent.trim();
    mani.textContent = '';
    text.split(/[ \n\t]+/).forEach((w, i, arr) => {
      const span = document.createElement('span');
      span.className = 'w';
      span.textContent = w;
      mani.appendChild(span);
      if (i < arr.length - 1) mani.appendChild(document.createTextNode(' '));
    });
    words = $$('.w', mani);
  }

  /* ------------------------------------------------------------------
     Bandes pellicule (vitesse liée au scroll)
     ------------------------------------------------------------------ */
  const marquees = $$('[data-marquee]').map((track) => ({
    track,
    group: track.firstElementChild,
    dir: Number(track.dataset.marquee) || -1,
    speed: Number(track.dataset.speed) || 1,
    x: 0,
    w: 0,
  }));
  function fillMarquee(m) {
    m.w = m.group.offsetWidth;
    if (!m.w) return;
    let guard = 0;
    while (m.track.children.length * m.w < window.innerWidth * 2 + m.w && guard < 20) {
      m.track.appendChild(m.group.cloneNode(true));
      guard += 1;
    }
  }

  /* ------------------------------------------------------------------
     Menu mobile
     ------------------------------------------------------------------ */
  const burger = $('.hd__burger');
  const menu = $('#menu');
  function setMenu(open) {
    if (!menu || !burger) return;
    menu.classList.toggle('is-open', open);
    root.classList.toggle('menu-open', open);
    burger.setAttribute('aria-expanded', String(open));
    $('[data-menu-label]', burger).textContent = open ? tr('Fermer', 'Close') : 'Menu';
  }
  if (burger) burger.addEventListener('click', () => setMenu(!menu.classList.contains('is-open')));
  if (menu) $$('a', menu).forEach((a) => a.addEventListener('click', () => setMenu(false)));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu && menu.classList.contains('is-open')) setMenu(false);
  });

  /* ------------------------------------------------------------------
     Pointeur (curseur viseur, aperçus)
     ------------------------------------------------------------------ */
  // Le viseur est dessiné comme curseur du système (images faites ici, au pixel près pour les
  // écrans Retina) : c'est l'ordinateur qui le déplace, donc aucun retard ni saccade, même
  // quand la page est chargée (vidéo, grain, flou). Blanc sur les parties sombres, noir sur
  // le papier ; il s'agrandit sur ce qui se clique, avec son étiquette (« Voir », « Lecture »…).
  const cursorOn = finePointer && !reduced;
  function buildCursors() {
    const INK = '#111111';
    const PAPER = '#ecece8';
    const font = getComputedStyle(root).getPropertyValue('--font') || 'monospace';
    // Une image du viseur, à l'échelle k (1 = écran normal, 2 = Retina)
    const draw = (k, color, halo, big, label) => {
      const W = big ? 96 : 32;
      const hx = W / 2;
      const hy = big ? 40 : 16;
      const c = document.createElement('canvas');
      c.width = W * k; c.height = W * k;
      const g = c.getContext('2d');
      g.scale(k, k);
      const box = big ? 64 : 28;
      const arm = big ? 9 : 7;
      const x0 = hx - box / 2; const y0 = hy - box / 2; const x1 = x0 + box; const y1 = y0 + box;
      const rects = [
        [x0, y0, arm, 1], [x0, y0, 1, arm], [x1 - arm, y0, arm, 1], [x1 - 1, y0, 1, arm],
        [x0, y1 - 1, arm, 1], [x0, y1 - arm, 1, arm], [x1 - arm, y1 - 1, arm, 1], [x1 - 1, y1 - arm, 1, arm],
        [hx - 2, hy - 2, 4, 4],
      ];
      // Un liseré de l'autre couleur, pour rester lisible sur les photos et les vidéos
      g.fillStyle = halo;
      rects.forEach(([x, y, w, h]) => g.fillRect(x - 0.75, y - 0.75, w + 1.5, h + 1.5));
      g.fillStyle = color;
      rects.forEach(([x, y, w, h]) => g.fillRect(x, y, w, h));
      if (label) {
        g.font = `700 10px ${font}`;
        if ('letterSpacing' in g) g.letterSpacing = '0.8px';
        g.textBaseline = 'top';
        const t = label.toUpperCase();
        g.lineWidth = 2.5; g.strokeStyle = halo; g.lineJoin = 'round';
        g.strokeText(t, x0, y1 + 6, W - x0 - 2);
        g.fillText(t, x0, y1 + 6, W - x0 - 2);
      }
      return { url: c.toDataURL('image/png'), hx, hy };
    };
    const cur = (tone, big, label) => {
      const color = tone === 'light' ? INK : PAPER;
      const halo = tone === 'light' ? 'rgba(236,236,232,.45)' : 'rgba(17,17,17,.45)';
      const a1 = draw(1, color, halo, big, label);
      const a2 = draw(2, color, halo, big, label);
      const fb = big ? 'pointer' : 'crosshair';
      return `cursor: url("${a1.url}") ${a1.hx} ${a1.hy}, ${fb};`
        + ` cursor: -webkit-image-set(url("${a1.url}") 1x, url("${a2.url}") 2x) ${a1.hx} ${a1.hy}, ${fb};`
        + ` cursor: image-set(url("${a1.url}") 1x, url("${a2.url}") 2x) ${a1.hx} ${a1.hy}, ${fb};`;
    };
    const H = ':is(a[href], button, [data-cursor], .frame, summary, label)';
    const labels = [...new Set($$('[data-cursor]').map((el) => el.dataset.cursor).filter(Boolean))];
    const esc = (v) => v.replace(/["\\]/g, '\\$&');
    let css = `html.has-cursor, html.has-cursor body, html.has-cursor [data-tone="dark"] { ${cur('dark', false)} }\n`
      + `html.has-cursor [data-tone="light"] { ${cur('light', false)} }\n`
      + `html.has-cursor ${H}, html.has-cursor [data-tone="dark"] ${H} { ${cur('dark', true)} }\n`
      + `html.has-cursor [data-tone="light"] ${H} { ${cur('light', true)} }\n`;
    labels.forEach((l) => {
      css += `html.has-cursor [data-cursor="${esc(l)}"], html.has-cursor [data-tone="dark"] [data-cursor="${esc(l)}"] { ${cur('dark', true, l)} }\n`
        + `html.has-cursor [data-tone="light"] [data-cursor="${esc(l)}"] { ${cur('light', true, l)} }\n`;
    });
    let st = $('#bz-cursor');
    if (!st) { st = document.createElement('style'); st.id = 'bz-cursor'; document.head.appendChild(st); }
    st.textContent = css;
  }
  if (cursorOn) {
    root.classList.add('has-cursor');
    buildCursors();
    // L'étiquette dans la typo du site, une fois celle-ci chargée
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(buildCursors);
  }

  // Inclinaison des tirages / du ticket
  if (finePointer && !reduced) {
    $$('[data-tilt]').forEach((el) => {
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5;
        const y = (e.clientY - r.top) / r.height - 0.5;
        el.style.setProperty('--ry', `${(x * 12).toFixed(2)}deg`);
        el.style.setProperty('--rx', `${(-y * 12).toFixed(2)}deg`);
      });
      el.addEventListener('pointerleave', () => {
        el.style.setProperty('--ry', '0deg');
        el.style.setProperty('--rx', '0deg');
      });
    });
  }

  // Boutons « magnétiques » : ils se laissent attirer par le curseur
  if (finePointer && !reduced) {
    $$('[data-magnetic]').forEach((el) => {
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        const x = e.clientX - (r.left + r.width / 2);
        const y = e.clientY - (r.top + r.height / 2);
        el.style.translate = `${(x * 0.28).toFixed(1)}px ${(y * 0.4).toFixed(1)}px`;
      });
      el.addEventListener('pointerleave', () => { el.style.translate = '0px 0px'; });
    });
  }

  /* ------------------------------------------------------------------
     Projets : filtres, vues, vidéo de fond, lecteur
     ------------------------------------------------------------------ */
  const work = $('.work');
  const list = $('.projects');
  const items = list ? $$('.project', list) : [];

  $$('[data-filter]').forEach((btn) => {
    const f = btn.dataset.filter;
    // Les catégories sans projet sont masquées automatiquement
    if (f !== 'all' && !items.some((i) => i.dataset.category === f)) btn.hidden = true;

    btn.addEventListener('click', () => {
      $$('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      list.classList.add('is-switching');
      setTimeout(() => {
        items.forEach((i) => { i.hidden = !(f === 'all' || i.dataset.category === f); });
        list.classList.remove('is-switching');
        $$('.project:not([hidden]) .project__title', list).forEach(scramble);
      }, reduced ? 0 : 200);
    });
  });

  $$('.views [data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.view;
      list.dataset.view = v;
      work.classList.toggle('is-grid', v === 'grid');
      $$('.views [data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      hidePreview();
    });
  });

  // Vue grille : l'aperçu animé se lance au survol de la vignette
  if (finePointer && !saveData && list) {
    $$('.project__link', list).forEach((a) => {
      const v = $('.project__media video', a);
      if (!v) return;
      a.addEventListener('pointerenter', () => {
        if (list.dataset.view === 'grid') v.play().catch(() => {});
      });
      a.addEventListener('pointerleave', () => v.pause());
    });
  }

  // Vue liste : la vidéo du projet survolé remplit toute la section
  const workBg = $('.work__bg');
  const bgVideo = workBg && $('video', workBg);
  let bgTimer = 0;

  function hidePreview() {
    clearTimeout(bgTimer);
    if (work) work.classList.remove('has-bg');
    if (bgVideo) bgVideo.pause();
  }
  if (finePointer && !reduced && !saveData && list && bgVideo) {
    $$('.project__link', list).forEach((a) => {
      a.addEventListener('pointerenter', () => {
        if (list.dataset.view !== 'list') return;
        clearTimeout(bgTimer);
        const v = $('.project__media video', a);
        // Projet sans aperçu animé (vidéo sur YouTube ou Vimeo) : pas de fond animé
        if (!v) { hidePreview(); return; }
        const src = v.getAttribute('src');
        if (bgVideo.getAttribute('src') !== src) {
          bgVideo.poster = v.getAttribute('poster') || '';
          bgVideo.src = src;
        }
        bgVideo.play().catch(() => {});
        work.classList.add('has-bg');
      });
    });
    list.addEventListener('pointerleave', () => {
      bgTimer = setTimeout(hidePreview, 150);
    });
  }

  // Sur téléphone / tablette (pas de survol), on affiche directement les vignettes
  if (!finePointer && list) {
    const gridBtn = $('.views [data-view="grid"]');
    if (gridBtn) gridBtn.click();
  }

  // Lecteur
  const player = $('.player');
  const pScreen = $('[data-player-screen]');
  const pTitle = $('[data-player-title]');
  const pCat = $('[data-player-cat]');
  const pCount = $('[data-player-count]');
  const pReel = $('[data-player-reel]');
  const pStrip = $('[data-reel-strip]');
  const pTc = $('[data-player-tc]');
  const pShare = $('[data-player-share]');
  const pAbout = $('[data-player-about]');
  const pad2 = (n) => String(n).padStart(2, '0');
  let pVideo = null; // la vidéo du lecteur (null pour YouTube / Vimeo)
  let pLink = null; // le projet ouvert

  /* Carrousel : un projet peut contenir plusieurs vidéos
     (<ol class="project__reel"> dans le <li class="project">) */
  let reel = null; // { items, i, video }

  function reelItems(a) {
    const ol = $('.project__reel', a.closest('.project') || a);
    if (!ol) return null;
    const items = $$('a', ol).map((l) => ({
      src: l.getAttribute('href'),
      poster: l.dataset.poster || '',
      title: l.textContent.trim(),
    }));
    return items.length > 1 ? items : null;
  }

  function buildReel(items, video) {
    reel = { items, i: 0, video };
    pStrip.replaceChildren(...items.map((it, k) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'reel__item';
      b.setAttribute('aria-label', `${pad2(k + 1)} — ${it.title}`);
      const th = document.createElement('span');
      th.className = 'reel__thumb';
      if (it.poster) {
        const img = document.createElement('img');
        img.src = it.poster; img.alt = ''; img.decoding = 'async';
        th.appendChild(img);
      }
      const cap = document.createElement('span');
      cap.className = 'reel__cap';
      const n = document.createElement('i');
      n.textContent = pad2(k + 1);
      cap.append(n, document.createTextNode(it.title));
      b.append(th, cap);
      b.addEventListener('click', () => showReel(k));
      li.appendChild(b);
      return li;
    }));
    video.addEventListener('ended', () => {
      if (reel && reel.video === video && reel.i < reel.items.length - 1) showReel(reel.i + 1);
    });
    pReel.hidden = false;
    player.classList.add('has-reel');
  }

  function showReel(i, first = false) {
    if (!reel) return;
    const n = reel.items.length;
    i = (i + n) % n;
    if (!first && i === reel.i) return;
    reel.i = i;
    const it = reel.items[i];
    const v = reel.video;
    v.poster = it.poster;
    v.src = it.src;
    v.play().catch(() => {});
    pCount.textContent = ` ${pad2(i + 1)}/${pad2(n)}`;
    const btns = $$('.reel__item', pStrip);
    btns.forEach((b, k) => b.setAttribute('aria-current', String(k === i)));
    const cur = btns[i];
    if (cur) {
      const li = cur.parentElement;
      pStrip.scrollTo({ left: li.offsetLeft - (pStrip.clientWidth - li.offsetWidth) / 2, behavior: first || reduced ? 'auto' : 'smooth' });
    }
    if (!first && !reduced) {
      pScreen.classList.remove('is-cut');
      void pScreen.offsetWidth;
      pScreen.classList.add('is-cut');
    }
  }

  function clearReel() {
    reel = null;
    if (pReel) pReel.hidden = true;
    if (pStrip) pStrip.replaceChildren();
    if (pCount) pCount.textContent = '';
    player.classList.remove('has-reel');
    pScreen.classList.remove('is-cut');
  }

  function embedFor(url) {
    if (!url || url === '#') return null;
    let m = url.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/);
    if (m) return { type: 'iframe', src: `https://www.youtube-nocookie.com/embed/${m[1]}?autoplay=1&rel=0&modestbranding=1&playsinline=1` };
    m = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
    if (m) return { type: 'iframe', src: `https://player.vimeo.com/video/${m[1]}?autoplay=1&title=0&byline=0&portrait=0&dnt=1` };
    if (/\.(mp4|webm|mov)(\?|#|$)/i.test(url)) return { type: 'video', src: url };
    return { type: 'link', src: url };
  }

  function setPlayerOpen(open) {
    playerOpen = open;
    root.classList.toggle('player-open', open);
    if (cursorOn) root.classList.toggle('has-cursor', !open);
    syncVideo();
  }

  // La vidéo d'un projet : data-video (la carte mène à la page du projet), sinon l'adresse du lien
  const videoOf = (a) => a.dataset.video || a.getAttribute('href');

  function openPlayer(a) {
    const emb = embedFor(videoOf(a));
    if (emb && emb.type === 'link') {
      window.open(emb.src, '_blank', 'noopener');
      return;
    }
    const title = `${$('.project__n', a).textContent} — ${$('.project__title', a).textContent}`;
    pTitle.textContent = title;
    pCat.textContent = `${$('.project__cat', a).textContent} · ${$('.project__year', a).textContent}`;
    pScreen.replaceChildren();
    clearReel();
    pLink = a;
    pVideo = null;
    const about = $('.project__about', a.closest('.project') || a);
    const aboutText = about ? about.textContent.trim() : '';
    if (pAbout) { pAbout.textContent = aboutText; pAbout.hidden = !aboutText; }
    player.classList.toggle('has-about', !!aboutText);

    if (!emb) {
      const card = document.createElement('span');
      card.className = 'testcard testcard--big';
      card.innerHTML = `<b>No signal</b><small>${tr('Vidéo bientôt en ligne', 'Video coming soon')}</small>`;
      pScreen.appendChild(card);
    } else if (emb.type === 'iframe') {
      const f = document.createElement('iframe');
      f.src = emb.src;
      f.title = title;
      f.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
      f.allowFullscreen = true;
      pScreen.appendChild(f);
    } else {
      const v = document.createElement('video');
      const thumb = $('.project__media video, .project__media img', a);
      const poster = thumb && (thumb.getAttribute('poster') || thumb.getAttribute('src'));
      if (poster && !/\.(mp4|webm|mov)$/i.test(poster)) v.poster = poster;
      v.controls = true;
      v.autoplay = true;
      v.playsInline = true;
      pScreen.appendChild(v);
      pVideo = v;
      watchSent = new Set();
      v.addEventListener('timeupdate', onWatch);
      // Avant le carrousel : à la fin d'une vidéo qui n'est pas la dernière, le carrousel enchaîne
      v.addEventListener('ended', () => {
        if (reel && reel.video === v && reel.i < reel.items.length - 1) return;
        showEndcard(v);
      });
      v.addEventListener('play', hideEndcard);
      const items = reelItems(a);
      if (items) {
        buildReel(items, v);
        showReel(0, true);
      } else {
        v.src = emb.src;
      }
    }
    window.dispatchEvent(new CustomEvent('bz:track', { detail: { name: 'video', title: $('.project__title', a).textContent.replace(/\s+/g, ' ').trim() } }));
    // Timecode et « lien à ce moment » : seulement pour nos propres vidéos
    if (pTc) { pTc.hidden = !pVideo; pTc.textContent = toTC(0); }
    if (pShare) pShare.hidden = !pVideo;
    hidePreview();
    setPlayerOpen(true);
    player.showModal();
  }

  /* Écran de fin : le projet suivant (dans le filtre en cours), revoir, ou nous écrire */
  let endcard = null;
  function hideEndcard() { if (endcard) endcard.hidden = true; }
  function showEndcard(v) {
    if (!pLink || !list) return;
    const links = $$('.project:not([hidden]) .project__link', list);
    const i = links.indexOf(pLink);
    const next = links.length > 1 ? links[(i + 1) % links.length] : null;
    if (!endcard) {
      endcard = document.createElement('div');
      endcard.className = 'endcard';
    }
    const k = document.createElement('span');
    k.className = 'endcard__k';
    k.textContent = next ? tr('Projet suivant', 'Next project') : tr('Fin', 'The end');
    const kids = [k];
    if (next) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'endcard__next';
      b.textContent = `${$('.project__title', next).textContent.replace(/\s+/g, ' ').trim()} →`;
      b.addEventListener('click', () => {
        if (next.dataset.video || next.dataset.photos) window.location.href = next.href; // page du projet suivant
        else openPlayer(next);
      });
      kids.push(b);
    }
    const row = document.createElement('div');
    row.className = 'endcard__row';
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'chip';
    again.textContent = tr('↺ Revoir', '↺ Watch again');
    again.addEventListener('click', () => {
      if (reel && reel.video === v && reel.i !== 0) showReel(0);
      else { v.currentTime = 0; v.play().catch(() => {}); }
      hideEndcard();
    });
    const write = document.createElement('button');
    write.type = 'button';
    write.className = 'chip';
    write.textContent = tr('Un projet comme ça ? Écrivez-nous', 'A project like this? Get in touch');
    write.addEventListener('click', () => {
      const c = $('#contact');
      if (!c) { window.location.href = tr('/#contact', '/en#contact'); return; }
      player.close();
      c.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
      const f = $('[data-qform] input[name="name"]');
      if (f) setTimeout(() => f.focus({ preventScroll: true }), reduced ? 0 : 700);
    });
    row.append(again, write);
    kids.push(row);
    endcard.replaceChildren(...kids);
    endcard.hidden = false;
    if (endcard.parentNode !== pScreen) pScreen.appendChild(endcard);
    const first = $('.endcard__next, .chip', endcard);
    if (first) first.focus({ preventScroll: true });
  }

  /* Lecteur de monteur : J recule, K pause, L avance (Maj : 1 s au lieu de 5),
     , et . image par image, F plein écran, M coupe le son */
  function playerKeys(e) {
    if (!pVideo || e.metaKey || e.ctrlKey || e.altKey) return;
    const v = pVideo;
    const end = Number.isFinite(v.duration) ? v.duration : Infinity;
    const jump = e.shiftKey ? 1 : 5;
    const k = e.key.toLowerCase();
    if (k === 'k') { if (v.paused) v.play().catch(() => {}); else v.pause(); }
    else if (k === 'j') v.currentTime = Math.max(0, v.currentTime - jump);
    else if (k === 'l') v.currentTime = Math.min(end, v.currentTime + jump);
    else if (k === ',') { v.pause(); v.currentTime = Math.max(0, v.currentTime - 1 / FPS); }
    else if (k === '.') { v.pause(); v.currentTime = Math.min(end, v.currentTime + 1 / FPS); }
    else if (k === 'f') {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (pScreen.requestFullscreen) pScreen.requestFullscreen().catch(() => {});
      else if (v.webkitEnterFullscreen) v.webkitEnterFullscreen();
    } else if (k === 'm') v.muted = !v.muted;
    else return;
    e.preventDefault();
  }

  // Statistiques : part réellement regardée de chaque vidéo (25, 50, 75 %, jusqu'au bout).
  // On additionne les passages vus (sauter en avant ne compte pas comme vu).
  let watchSent = new Set();
  const track = (detail) => window.dispatchEvent(new CustomEvent('bz:track', { detail }));
  function watchLabel() {
    const base = pLink ? $('.project__title', pLink).textContent.replace(/\s+/g, ' ').trim() : '';
    return reel && reel.items[reel.i] ? `${base} · ${reel.items[reel.i].title}` : base;
  }
  function onWatch(e) {
    const v = e.currentTarget;
    const d = v.duration;
    if (!Number.isFinite(d) || d <= 0) return;
    let seen = 0;
    for (let i = 0; i < v.played.length; i += 1) seen += v.played.end(i) - v.played.start(i);
    const pct = (seen / d) * 100;
    const label = watchLabel();
    [[25, 25], [50, 50], [75, 75], ['fin', 95]].forEach(([step, min]) => {
      const key = `${label}|${step}`;
      if (pct >= min && !watchSent.has(key)) {
        watchSent.add(key);
        track({ name: 'watch', title: label, step });
      }
    });
  }

  // Lien vers le moment affiché : bordzz.fr/#p=004&v=2&t=83.5
  function momentUrl() {
    const n = pLink ? $('.project__n', pLink).textContent.trim() : '';
    const t = pVideo ? Math.floor(pVideo.currentTime * 10) / 10 : 0;
    let h = `#p=${n}`;
    if (reel) h += `&v=${reel.i + 1}`;
    if (t > 0) h += `&t=${t}`;
    return `${location.origin}${location.pathname}${h}`;
  }

  // À l'arrivée par un tel lien, on ouvre le projet au bon moment
  function openFromHash() {
    const m = location.hash.match(/^#p=(\d+)(?:&v=(\d+))?(?:&t=([\d.]+))?/);
    if (!m || !player || player.open) return;
    const a = $$('.project__link').find((l) => $('.project__n', l).textContent.trim() === m[1]);
    if (!a || (a.dataset.photos && !a.dataset.video)) return;
    openPlayer(a);
    if (m[2] && reel) showReel(Number(m[2]) - 1);
    const t = Number(m[3] || 0);
    if (t > 0 && pVideo) {
      const v = pVideo;
      const seek = () => { v.currentTime = Math.min(t, Math.max(0, (v.duration || t) - 0.1)); };
      if (v.readyState >= 1) seek();
      else v.addEventListener('loadedmetadata', seek, { once: true });
    }
  }

  // Page d'un projet : sa carte dans la liste porte aria-current="page"
  const current = $('.project__link[aria-current="page"]');

  if (player) {
    // Ancienne liste (le lien est la vidéo elle-même) : on ouvre le lecteur ; sinon le lien mène à la page du projet
    if (list) {
      list.addEventListener('click', (e) => {
        const a = e.target.closest('.project__link');
        if (!a || a.dataset.video || a.dataset.photos) return; // projet 100 % photo : sa page
        e.preventDefault();
        openPlayer(a);
      });
    }
    // Boutons « Regarder » des pages projet : data-play = numéro de la vidéo (0 = la première)
    $$('[data-play]').forEach((b) => b.addEventListener('click', (e) => {
      if (!current) return;
      e.preventDefault(); // sans JavaScript, le lien ouvre simplement la vidéo
      openPlayer(current);
      const k = Number(b.dataset.play) || 0;
      if (k && reel) showReel(k);
    }));
    $('[data-player-close]').addEventListener('click', () => player.close());
    player.addEventListener('click', (e) => { if (e.target === player) player.close(); });
    player.addEventListener('close', () => {
      if (player.open) return; // rouvert entre-temps : ne pas effacer le nouveau projet
      pScreen.replaceChildren();
      clearReel();
      pVideo = null;
      pLink = null;
      setPlayerOpen(false);
      if (/^#p=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
    });
    player.addEventListener('keydown', playerKeys);
    if (pShare) {
      pShare.dataset.label = pShare.textContent;
      pShare.addEventListener('click', async () => {
        const url = momentUrl();
        track({ name: 'share', title: watchLabel() });
        try {
          await navigator.clipboard.writeText(url);
          pShare.textContent = tr('Lien copié ✓', 'Link copied ✓');
        } catch (e) {
          window.prompt(tr('Lien vers ce moment :', 'Link to this moment:'), url);
        }
        setTimeout(() => { pShare.textContent = pShare.dataset.label; }, 1800);
      });
    }
    window.addEventListener('hashchange', openFromHash);
    openFromHash();
    if (pReel) {
      $('[data-reel-prev]').addEventListener('click', () => reel && showReel(reel.i - 1));
      $('[data-reel-next]').addEventListener('click', () => reel && showReel(reel.i + 1));
      // Flèches ← → du clavier (sauf quand la vidéo a le focus : elles servent alors à avancer dans la vidéo)
      player.addEventListener('keydown', (e) => {
        if (!reel || e.target instanceof HTMLVideoElement) return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          showReel(reel.i + (e.key === 'ArrowRight' ? 1 : -1));
        }
      });
    }
  }

  /* Bouton « Demander un devis » flottant : il apparaît une fois le haut de page passé,
     et s'efface quand le formulaire de devis (ou le pied de page) est à l'écran */
  /* Visionneuse des photos (pages projet) : plein écran, flèches, glisser du doigt, Échap */
  const gallery = $('[data-gallery]');
  if (gallery) {
    const shots = $$('[data-photo]', gallery);
    const items = shots.map((a) => ({ src: a.getAttribute('href'), alt: ($('img', a) || {}).alt || '', w: Number(a.dataset.w) || 3, h: Number(a.dataset.h) || 2 }));
    const lb = document.createElement('dialog');
    lb.className = 'lb';
    lb.setAttribute('aria-label', tr('Photos du projet', 'Project photos'));
    lb.innerHTML = '<div class="lb__bar"><span class="lb__n" data-lb-n></span><span class="lb__title" data-lb-title></span><button class="chip" type="button" data-lb-close></button></div>'
      + '<div class="lb__stage" data-lb-stage><img class="lb__img" data-lb-img alt=""><button class="lb__nav lb__nav--prev" type="button" data-lb-prev>←</button><button class="lb__nav lb__nav--next" type="button" data-lb-next>→</button></div>'
      + '<p class="lb__hint">' + tr('← → pour naviguer · Échap pour fermer', '← → to browse · Esc to close') + '</p>';
    document.body.append(lb);
    const img = $('[data-lb-img]', lb);
    const nEl = $('[data-lb-n]', lb);
    const closeBtn = $('[data-lb-close]', lb);
    closeBtn.textContent = tr('Fermer ✕', 'Close ✕');
    $('[data-lb-prev]', lb).setAttribute('aria-label', tr('Photo précédente', 'Previous photo'));
    $('[data-lb-next]', lb).setAttribute('aria-label', tr('Photo suivante', 'Next photo'));
    $('[data-lb-title]', lb).textContent = ($('#pj-title') || {}).textContent || '';
    let at = 0;
    const preload = (k) => { const it = items[(k + items.length) % items.length]; if (it) { const im = new Image(); im.src = it.src; } };
    function showPhoto(k) {
      at = (k + items.length) % items.length;
      const it = items[at];
      img.classList.remove('is-in');
      img.src = it.src;
      img.alt = it.alt;
      img.width = it.w;
      img.height = it.h;
      nEl.textContent = `${pad2(at + 1)} / ${pad2(items.length)}`;
      const done = () => requestAnimationFrame(() => img.classList.add('is-in'));
      if (img.complete) done(); else img.addEventListener('load', done, { once: true });
      preload(at + 1);
      preload(at - 1);
    }
    lb.classList.toggle('is-single', items.length < 2);
    shots.forEach((a, k) => a.addEventListener('click', (e) => {
      e.preventDefault();
      showPhoto(k);
      root.classList.add('player-open');
      if (cursorOn) root.classList.remove('has-cursor');
      lb.showModal();
      window.dispatchEvent(new CustomEvent('bz:track', { detail: { name: 'photo', title: $('[data-lb-title]', lb).textContent.trim() } }));
    }));
    lb.addEventListener('close', () => {
      root.classList.remove('player-open');
      if (cursorOn) root.classList.add('has-cursor');
      const a = shots[at];
      if (a) a.focus({ preventScroll: true });
    });
    closeBtn.addEventListener('click', () => lb.close());
    $('[data-lb-prev]', lb).addEventListener('click', () => showPhoto(at - 1));
    $('[data-lb-next]', lb).addEventListener('click', () => showPhoto(at + 1));
    lb.addEventListener('click', (e) => { if (e.target === lb || e.target.matches('[data-lb-stage]')) lb.close(); });
    lb.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); showPhoto(at - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); showPhoto(at + 1); }
    });
    // Glisser du doigt : gauche / droite pour changer de photo
    let x0 = null;
    let y0 = 0;
    img.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') { x0 = e.clientX; y0 = e.clientY; } });
    img.addEventListener('pointerup', (e) => {
      if (x0 === null) return;
      const dx = e.clientX - x0;
      const dy = e.clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) showPhoto(at + (dx < 0 ? 1 : -1));
    });
    img.addEventListener('pointercancel', () => { x0 = null; });
  }

  const fab = $('[data-fab]');
  if (fab) {
    const form = $('#contact') && $('.contact');
    const hidden = new Set();
    const watch = (el) => {
      if (!el) return;
      new IntersectionObserver(([e]) => {
        if (e.isIntersecting) hidden.add(el); else hidden.delete(el);
        syncFab();
      }, { threshold: 0.1 }).observe(el);
    };
    const syncFab = () => fab.classList.toggle('is-on', window.scrollY > window.innerHeight * 0.6 && !hidden.size);
    watch(form);
    if (form) watch($('.ft'));
    window.addEventListener('scroll', syncFab, { passive: true });
    syncFab();
    fab.addEventListener('click', (e) => {
      window.dispatchEvent(new CustomEvent('bz:track', { detail: { name: 'contact', what: 'bouton-devis' } }));
      if (!form) return; // page projet : le lien mène au formulaire de l'accueil
      e.preventDefault();
      $('#contact').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
      const f = $('[data-qform] input[name="name"]');
      if (f) setTimeout(() => f.focus({ preventScroll: true }), reduced ? 0 : 900);
    });
  }

  /* Statistiques : les clics vers l'association (mail, adresse copiée, Instagram) */
  document.addEventListener('click', (e) => {
    const t = e.target.closest('a[href^="mailto:"], [data-copy], a[href*="instagram.com"]');
    if (!t) return;
    const what = t.matches('[data-copy]') ? 'copie' : t.matches('a[href^="mailto:"]') ? 'mail' : 'instagram';
    window.dispatchEvent(new CustomEvent('bz:track', { detail: { name: 'contact', what } }));
  });

  /* Formulaire « Demander un devis » : la demande part à la base, qui prévient l'équipe par mail */
  const qform = $('[data-qform]');
  if (qform) {
    const status = $('[data-qform-status]', qform);
    const btn = $('button[type="submit"]', qform);
    const say = (text, kind) => {
      status.textContent = text;
      status.classList.toggle('is-ok', kind === 'ok');
      status.classList.toggle('is-err', kind === 'err');
    };
    qform.addEventListener('input', (e) => { if (e.target.hasAttribute('aria-invalid')) e.target.removeAttribute('aria-invalid'); });
    qform.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = qform.elements;
      const val = (n) => (f[n] ? f[n].value.trim() : '');
      const bad = (n, msg) => { f[n].setAttribute('aria-invalid', 'true'); f[n].focus(); say(msg, 'err'); };
      $$('[aria-invalid]', qform).forEach((x) => x.removeAttribute('aria-invalid'));
      if (val('name').length < 2) return bad('name', tr('Indiquez votre nom.', 'Please enter your name.'));
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(val('email'))) return bad('email', tr('Cette adresse mail n\'a pas l\'air valide.', 'This email address doesn\'t look right.'));
      if (val('message').length < 10) return bad('message', tr('Dites-nous en un peu plus sur votre projet.', 'Tell us a little more about your project.'));
      const cfg = (window.BZ_CONFIG && window.BZ_CONFIG.espace) || {};
      const mail = (window.BZ_CONFIG && window.BZ_CONFIG.email) || 'contact@bordzz.fr';
      btn.disabled = true;
      say(tr('Envoi…', 'Sending…'));
      try {
        const r = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/contact_request`, {
          method: 'POST',
          headers: { apikey: cfg.supabaseKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ p: {
            name: val('name'), email: val('email'), kind: val('kind'), date: val('date'), place: val('place'),
            message: val('message'), website: val('website'), lang: EN ? 'en' : 'fr',
          } }),
        });
        const data = await r.json().catch(() => null);
        if (!r.ok) throw new Error((data && data.message) || '');
        qform.reset();
        say(tr('Merci, c\'est envoyé ! On vous répond sous 48 h, à l\'adresse indiquée.', 'Thanks, it\'s sent! We\'ll get back to you within 48 hours.'), 'ok');
        window.dispatchEvent(new CustomEvent('bz:track', { detail: { name: 'contact', what: 'formulaire' } }));
      } catch (err) {
        const m = err && err.message && !/fetch|network/i.test(err.message) ? err.message : '';
        say(m || tr(`L'envoi n'a pas marché. Écrivez-nous à ${mail}.`, `Sending failed. Please email us at ${mail}.`), 'err');
      } finally {
        btn.disabled = false;
      }
    });
  }

  /* FR ⇄ EN : on reste sur la même partie de la page */
  $$('.hd__lang a:not([aria-current])').forEach((a) => {
    a.addEventListener('click', () => {
      const here = $('.hd__nav a[aria-current]');
      if (here && here.hash) a.hash = here.hash;
    });
  });

  /* ------------------------------------------------------------------
     Copier l'adresse mail
     ------------------------------------------------------------------ */
  $$('[data-copy]').forEach((btn) => {
    btn.dataset.label = btn.textContent;
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        btn.textContent = tr('Copié ✓', 'Copied ✓');
        setTimeout(() => { btn.textContent = btn.dataset.label; }, 1800);
      } catch (e) {
        window.location.href = `mailto:${btn.dataset.copy}`;
      }
    });
  });

  /* ------------------------------------------------------------------
     Mesures (recalculées au redimensionnement)
     ------------------------------------------------------------------ */
  const hd = $('.hd');
  const heroTc = $('[data-hero-tc]');
  const navLinks = $$('.hd__nav a');
  const toned = $$('main > [data-tone], body > footer[data-tone]');

  const heroMedia = $('.hero__media');
  const heroDim = $('.hero__dim');
  const heroContent = $('.hero__content');
  const hud = $('.hud');
  const stacks = $$('.stack');
  const covers = stacks.map((el) => {
    const c = document.createElement('i');
    c.className = 'stack__cover';
    c.setAttribute('aria-hidden', 'true');
    el.appendChild(c);
    return c;
  });
  const team = $('.team');
  const film = $('.film');
  const frameImgs = $$('.frame__img img');
  const footer = $('.ft');
  const ftWord = $('[data-ftword]');

  let vw = window.innerWidth;
  let vh = window.innerHeight;
  let sections = [];
  let stackData = [];
  let teamBox = null;
  let footTop = 0;
  let docMax = 1;

  // Position « de mise en page » d'une section, même quand elle est collée (sticky) :
  // on mesure l'ancre posée juste avant elle.
  function layoutTop(el) {
    const prev = el.previousElementSibling;
    const ref = prev && prev.classList.contains('anchor') ? prev : el;
    return ref.getBoundingClientRect().top + window.scrollY;
  }

  function measure() {
    vw = window.innerWidth;
    vh = window.innerHeight;
    sections = toned.map((el) => {
      const prev = el.previousElementSibling;
      const top = layoutTop(el);
      const id = el.id || (prev && prev.classList.contains('anchor') ? prev.id : '');
      return { top, bottom: top + el.offsetHeight, tone: el.dataset.tone, id };
    });
    if (!reduced) stacks.forEach((el) => { el.style.top = `${Math.min(0, vh - el.offsetHeight)}px`; });
    stackData = stacks.map((el, i) => ({ el, cover: covers[i], nextTop: i < stacks.length - 1 ? layoutTop(stacks[i + 1]) : null, c: -1 }));
    if (team) teamBox = { top: layoutTop(team), h: team.offsetHeight };
    if (footer) footTop = footer.getBoundingClientRect().top + window.scrollY;
    docMax = Math.max(1, root.scrollHeight - vh);
    marquees.forEach(fillMarquee);
  }
  measure();
  new ResizeObserver(measure).observe(document.body);
  window.addEventListener('resize', measure);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
  window.addEventListener('load', measure);

  /* ------------------------------------------------------------------
     Boucle d'animation
     ------------------------------------------------------------------ */
  let lastT = performance.now();
  let lastY = window.scrollY;
  let vel = 0;
  let scrollDir = 1;
  let heroFrames = 0;
  let lastHeroF = -1;
  let lastActive = null;
  let skew = 0;
  let heroWasMoved = false;
  let lastPlayerF = -1;

  function loop(t) {
    const dt = Math.min(64, t - lastT) || 16;
    lastT = t;
    const y = window.scrollY;
    const inst = ((y - lastY) / dt) * 1000;
    lastY = y;
    vel = lerp(vel, inst, 0.12);
    if (Math.abs(inst) > 1) scrollDir = inst > 0 ? 1 : -1;

    // Ton de l'en-tête, lien actif
    const yHead = y + 32;
    const yMid = y + vh * 0.5;
    let tone = 'dark';
    let active = '';
    for (const s of sections) {
      if (yHead >= s.top && yHead < s.bottom) tone = s.tone;
      if (yMid >= s.top && yMid < s.bottom) active = s.id;
    }
    if (hd && hd.dataset.tone !== tone) hd.dataset.tone = tone;
    if (hd) hd.classList.toggle('is-scrolled', y > vh * 0.9);
    if (active !== lastActive) {
      navLinks.forEach((a) => {
        if (a.hash === `#${active}`) a.setAttribute('aria-current', 'location');
        else a.removeAttribute('aria-current');
      });
      lastActive = active;
    }

    // Timecode « REC » du hero
    if (heroVisible && !heroPaused && root.classList.contains('is-ready')) heroFrames += (dt / 1000) * FPS;
    const hf = Math.floor(heroFrames);
    if (hf !== lastHeroF && heroTc) { heroTc.textContent = toTC(hf); lastHeroF = hf; }

    // Timecode du lecteur, image par image
    if (playerOpen && pVideo && pTc) {
      const pf = Math.floor(pVideo.currentTime * FPS + 0.001);
      if (pf !== lastPlayerF) { pTc.textContent = toTC(pf); lastPlayerF = pf; }
    }

    // Manifeste
    if (words.length) {
      const r = mani.getBoundingClientRect();
      if (r.bottom > -vh && r.top < vh * 2) {
        const prog = clamp((vh * 0.82 - r.top) / (r.height + vh * 0.25), 0, 1);
        const n = Math.round(prog * words.length);
        if (n !== litCount) {
          litCount = n;
          words.forEach((w, i) => w.classList.toggle('is-on', i < n));
        }
      }
    }

    if (!reduced) {
      // Hero : l'écran recule, s'arrondit et s'assombrit pendant que la page monte
      if (heroMedia && !sda && y < vh * 1.2) {
        const p = clamp(y / vh, 0, 1);
        heroMedia.style.transform = `translate3d(0,${(y * 0.4).toFixed(1)}px,0) scale(${(1 - p * 0.09).toFixed(4)})`;
        heroMedia.style.borderRadius = `${(p * 40).toFixed(1)}px`;
        if (heroDim) heroDim.style.opacity = (p * 0.6).toFixed(3);
        if (p > 0.001) {
          heroContent.style.transform = `translate3d(0,${(y * 0.22).toFixed(1)}px,0)`;
          heroContent.style.opacity = Math.max(0, 1 - p * 1.5).toFixed(3);
          if (hud) hud.style.opacity = Math.max(0, 1 - p * 2).toFixed(3);
          heroWasMoved = true;
        } else if (heroWasMoved) {
          heroContent.style.transform = '';
          heroContent.style.opacity = '';
          if (hud) hud.style.opacity = '';
          heroWasMoved = false;
        }
      }

      // Feuilles empilées : celle du dessous s'assombrit quand la suivante arrive
      for (const d of stackData) {
        if (d.nextTop == null) continue;
        const c = clamp(1 - (d.nextTop - y) / vh, 0, 1);
        if (Math.abs(c - d.c) > 0.004) { d.cover.style.opacity = (c * 0.65).toFixed(3); d.c = c; }
      }

      // Bandes pellicule : vitesse et inclinaison liées au défilement
      skew = lerp(skew, clamp(-vel * 0.004, -9, 9), 0.1);
      const speed = 42 + Math.min(Math.abs(vel) * 0.3, 1200);
      marquees.forEach((m) => {
        if (!m.w) return;
        m.x += m.dir * scrollDir * speed * m.speed * (dt / 1000);
        if (m.x <= -m.w) m.x += m.w;
        else if (m.x > 0) m.x -= m.w;
        m.track.style.transform = `translate3d(${m.x.toFixed(2)}px,0,0) skewX(${skew.toFixed(2)}deg)`;
      });

      // Équipe : la pellicule dérive, les portraits glissent dans leur cadre
      if (teamBox && film && !sda && vw > 900) {
        const r = teamBox.top - y;
        if (r < vh && r + teamBox.h > 0) {
          const tp = clamp((vh - r) / (vh + teamBox.h), 0, 1);
          film.style.setProperty('--fx', `${((0.5 - tp) * 64).toFixed(1)}px`);
          const py = `${((tp - 0.5) * -46).toFixed(1)}px`;
          frameImgs.forEach((img) => img.style.setProperty('--py', py));
        }
      }

      // Footer : le grand logo arrive en glissant
      if (ftWord && !sda) {
        const fStart = Math.min(footTop - vh, docMax - 1);
        const fp = clamp((y - fStart) / Math.max(1, docMax - fStart), 0, 1);
        const e = 1 - Math.pow(1 - fp, 3);
        ftWord.style.transform = `translate3d(${((1 - e) * 35).toFixed(2)}%,0,0) skewX(${(skew * 0.6).toFixed(2)}deg)`;
        ftWord.style.opacity = (0.15 + e * 0.85).toFixed(3);
      }
    }


    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
