// ==========================================================================
// BORDZZ — fabrique une page par projet, en français et en anglais :
//   projets/<id>/index.html  → bordzz.fr/projets/<id>/
//   projects/<id>/index.html → bordzz.fr/projects/<id>/
//
//   node tools/build-projects.mjs      (après node tools/build-en.mjs)
//
// Source : data/portfolio.json (géré depuis l'espace, onglet Portfolio).
// Les pages reprennent les briques de l'accueil (css/style.css, js/main.js) : en-tête,
// hero viseur, bande pellicule, lecteur, liste des projets, pied de page. Certains blocs
// sont copiés tels quels depuis index.html / en.html (politique de sécurité, script de
// tête, logos, lecteur) pour rester identiques.
// Le script :
//   - écrit les pages (vidéos, fiche, données structurées VideoObject) ;
//   - efface la page d'un projet retiré du portfolio ;
//   - met à jour la liste des pages dans sitemap.xml et dans llms.txt (entre les repères).
// Il tourne aussi tout seul sur GitHub (.github/workflows/pages-projets.yml) à chaque
// publication du portfolio : rien à faire à la main.
// Les pages ne se modifient jamais à la main : modifier ce script, puis le relancer.
// ==========================================================================
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WORDS, renderProjects, projectPath } from '../supabase/functions/portfolio/index.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const SITE = 'https://bordzz.fr';
const { projects } = JSON.parse(readFileSync(`${root}data/portfolio.json`, 'utf8'));
const today = new Date().toISOString().slice(0, 10);

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const abs = (p) => `${SITE}/${String(p).replace(/^\//, '')}`;
const pad = (n, l = 2) => String(n).padStart(l, '0');
const split = (t) => { const [a, b] = String(t).split(' // '); return { name: a.trim(), kind: (b || '').trim() }; };

/* ------------------------------------------------- textes selon la langue */
const L = {
  fr: {
    lang: 'fr', locale: 'fr_FR', home: '/', src: 'index.html',
    skip: 'Aller au contenu', homeLabel: 'BORDZZ — accueil', navLabel: 'Navigation principale', mobileNav: 'Navigation mobile',
    nav: [['presentation', 'Présentation'], ['equipe', 'Équipe'], ['projets', 'Projets'], ['contact', 'Contact']],
    langLabel: 'Langue', menu: 'Menu', crumbs: "Fil d'Ariane", projectsWord: 'Projets',
    watch: 'Regarder le film', watchMany: 'Regarder les vidéos', seePhotos: 'Voir les photos', pause: 'Pause', play: 'Lecture', zoom: 'Agrandir',
    count: (n) => (n > 1 ? `${n} vidéos` : '1 vidéo'),
    countPh: (n) => (n > 1 ? `${n} photos` : '1 photo'),
    secVideos: (n) => (n > 1 ? `Vidéos · ${n} films` : 'Vidéo · le film'),
    secPhotos: (n) => `Photos · ${n > 1 ? `${n} images` : 'une image'}`,
    photoAlt: (name, k) => `${name}, photo ${k} par BORDZZ`,
    secSheet: 'Le projet · fiche technique', secAll: 'Tous les projets · aftermovies, clips, concerts',
    fProject: 'Projet', fType: 'Type', fYear: 'Année', fVideos: 'Vidéos', fPhotos: 'Photos', fBy: 'Réalisation',
    by: 'association loi 1901 de production vidéo',
    ctaLead: 'Un projet comme ça&nbsp;? On en fait un film.',
    ctaSub: 'Aftermovies, clips, festivals, concerts, sport, partout en francophonie. Devis gratuit, réponse sous 48&nbsp;h.',
    ctaBtn: 'Demander un devis', contact: '/#contact', copy: "Copier l'adresse",
    viewsLabel: 'Affichage', list: 'Liste', grid: 'Grille', cols: ['N°', 'Projet', 'Catégorie', 'Année'],
    ft: '© 2026 BORDZZ — Association de production vidéo', top: 'Haut de page ↑',
    desc: (p) => `${p.title}, ${(p.videos || []).length ? 'vidéo réalisée' : 'photos réalisées'} par BORDZZ, association de production vidéo.`,
    about: (p) => p.about,
  },
  en: {
    lang: 'en', locale: 'en_GB', home: '/en', src: 'en.html',
    skip: 'Skip to content', homeLabel: 'BORDZZ — home', navLabel: 'Main navigation', mobileNav: 'Mobile navigation',
    nav: [['presentation', 'About'], ['equipe', 'Team'], ['projets', 'Work'], ['contact', 'Contact']],
    langLabel: 'Language', menu: 'Menu', crumbs: 'Breadcrumb', projectsWord: 'Work',
    watch: 'Watch the film', watchMany: 'Watch the videos', seePhotos: 'See the photos', pause: 'Pause', play: 'Play', zoom: 'Enlarge',
    count: (n) => (n > 1 ? `${n} videos` : '1 video'),
    countPh: (n) => (n > 1 ? `${n} photos` : '1 photo'),
    secVideos: (n) => (n > 1 ? `Videos · ${n} films` : 'Video · the film'),
    secPhotos: (n) => `Photos · ${n > 1 ? `${n} images` : 'one image'}`,
    photoAlt: (name, k) => `${name}, photo ${k} by BORDZZ`,
    secSheet: 'The project · fact sheet', secAll: 'All projects · aftermovies, music videos, concerts',
    fProject: 'Project', fType: 'Type', fYear: 'Year', fVideos: 'Videos', fPhotos: 'Photos', fBy: 'Made by',
    by: 'non-profit video production collective',
    ctaLead: 'A project like this? Let’s make it a film.',
    ctaSub: 'Aftermovies, music videos, festivals, concerts, sport, across the French-speaking world. Free quote, reply within 48 hours.',
    ctaBtn: 'Request a quote', contact: '/en#contact', copy: 'Copy address',
    viewsLabel: 'View', list: 'List', grid: 'Grid', cols: ['No.', 'Project', 'Category', 'Year'],
    ft: '© 2026 BORDZZ — Non-profit video production', top: 'Back to top ↑',
    desc: (p) => `${p.title}, ${(p.videos || []).length ? 'a video' : 'photos'} by BORDZZ, non-profit video production collective.`,
    about: (p) => p.about_en || p.about,
  },
};

/* ------------------------------------------------- blocs repris de l'accueil */
function pick(html, re, what, file) {
  const m = html.match(re);
  if (!m) throw new Error(`Bloc introuvable dans ${file} : ${what}`);
  return m[0];
}
const BLOCKS = {};
for (const t of Object.values(L)) {
  const html = readFileSync(`${root}${t.src}`, 'utf8');
  BLOCKS[t.lang] = {
    csp: pick(html, /<meta http-equiv="Content-Security-Policy"[^>]*>/, 'CSP', t.src),
    head: pick(html, /  <script>\n[\s\S]*?<\/script>/, 'script de tête', t.src),
    sprite: pick(html, /  <svg width="0" height="0"[\s\S]*?<\/svg>/, 'logos', t.src),
    player: pick(html, /  <dialog class="player"[\s\S]*?<\/dialog>/, 'lecteur', t.src),
    css: pick(html, /css\/style\.css\?v=[^"]+/, 'version du CSS', t.src),
    js: pick(html, /js\/main\.js\?v=[^"]+/, 'version du JS', t.src),
    font: pick(html, /assets\/fonts\/[^"]+\.css/, 'typo', t.src),
  };
}

// Date de mise en ligne d'une vidéo : son premier enregistrement dans le dépôt (sinon aujourd'hui)
function uploaded(file) {
  try {
    const out = execFileSync('git', ['log', '--diff-filter=A', '--follow', '--format=%as', '--', file], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    return out.at(-1) || today;
  } catch { return today; }
}
// Dernière modification d'un fichier (pour le sitemap)
function changed(file) {
  try { return execFileSync('git', ['log', '-1', '--format=%as', '--', file], { cwd: root, encoding: 'utf8' }).trim() || today; } catch { return today; }
}

// Liste des projets de l'accueil, adresses rendues absolues (la page est dans un sous-dossier)
function listHtml(p, lang) {
  const html = renderProjects(projects, lang)
    .replace(/(\s(?:href|src|poster|data-poster|data-video)=")(?!https?:|\/|#|mailto:)/g, '$1/');
  const me = `href="/${projectPath(p, lang)}"`;
  if (!html.includes(me)) throw new Error(`Carte du projet ${p.id} introuvable`);
  return html.replace(me, `${me} aria-current="page"`);
}

/* ------------------------------------------------- une page */
function page(p, i, lang) {
  const t = L[lang];
  const B = BLOCKS[lang];
  const other = lang === 'fr' ? 'en' : 'fr';
  const cats = WORDS[lang].cats;
  const { name, kind } = split(p.title);
  const cat = cats[p.category] || p.category;
  const plain = kind ? `${name} — ${kind}` : name;
  const about = t.about(p) || '';
  const desc = about || t.desc(p);
  const url = `${SITE}/${projectPath(p, lang)}`;
  const altUrl = `${SITE}/${projectPath(p, other)}`;
  const n = pad(i + 1, 3);
  const poster = (v) => v.poster || p.cover;
  const vids = (p.videos || []).map((v) => ({ ...v, date: uploaded(v.src), label: v.title || kind || name }));
  const many = vids.length > 1;
  const photos = (p.photos || []).map((ph) => ({ ...ph, date: uploaded(ph.src) }));
  const counts = [vids.length ? t.count(vids.length) : '', photos.length ? t.countPh(photos.length) : ''].filter(Boolean);
  // Numéros des sections : (01) vidéos, puis photos, fiche, tous les projets (selon ce que contient le projet)
  let secN = 0;
  const num = () => `(${pad(++secN)})`;
  const org = { '@id': `${SITE}/#org` };

  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      ...vids.map((v, k) => ({
        '@type': 'VideoObject',
        '@id': `${url}#video-${k + 1}`,
        name: many ? `${name} — ${v.label}` : plain,
        description: desc,
        thumbnailUrl: abs(poster(v)),
        contentUrl: abs(v.src),
        uploadDate: v.date,
        inLanguage: lang,
        genre: cat,
        creator: { '@id': `${SITE}/#org` },
        publisher: { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'BORDZZ', url: `${SITE}/`, logo: { '@type': 'ImageObject', url: `${SITE}/assets/logo/bordzz-square.png`, width: 512, height: 512 } },
      })),
      // Les photos (Google Images : auteur et crédit)
      ...photos.map((ph, k) => ({
        '@type': 'ImageObject',
        '@id': `${url}#photo-${k + 1}`,
        name: t.photoAlt(name, k + 1),
        contentUrl: abs(ph.src),
        width: ph.w,
        height: ph.h,
        uploadDate: ph.date,
        creator: org,
        copyrightHolder: org,
        creditText: 'BORDZZ',
        copyrightNotice: `© ${p.year} BORDZZ`,
      })),
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'BORDZZ', item: `${SITE}${t.home}` },
          { '@type': 'ListItem', position: 2, name: t.projectsWord, item: `${SITE}${t.home}#projets` },
          { '@type': 'ListItem', position: 3, name: plain, item: url },
        ],
      },
    ],
  };
  const ldText = JSON.stringify(ld, null, 2).replace(/</g, '\\u003c').split('\n').map((l) => `  ${l}`).join('\n');

  // Bande pellicule : les vidéos du projet, sinon son nom
  const stripWords = many ? vids.map((v) => v.label) : [name, kind || cat, p.year, 'BORDZZ'];
  const strip = stripWords.map((w) => `          <span class="strip__item">${esc(w)}</span><svg class="strip__z"><use href="#bz-z"/></svg>`).join('\n');

  const shots = vids.map((v, k) => `        <li data-reveal style="--d:${(Math.min(k, 5) * 0.06).toFixed(2)}s">
          <a class="pj-shot" href="/${esc(v.src)}" data-play="${k}" data-cursor="${t.play}">
            <span class="pj-shot__media">${k === 0
    // Le film principal est une vraie vidéo dans la page (Google n'indexe une vidéo que si la page la contient) ;
    // rien ne se charge avant le clic, qui ouvre le lecteur plein écran
    ? `<video src="/${esc(v.src)}" poster="/${esc(poster(v))}" preload="none" playsinline muted title="${esc(many ? `${name} — ${v.label}` : plain)}"></video>`
    : `<img src="/${esc(poster(v))}" alt="" loading="${k < 2 ? 'eager' : 'lazy'}" decoding="async">`}<span class="pj-shot__play" aria-hidden="true">▶</span></span>
            <span class="pj-shot__n">${pad(k + 1)}</span>
            <span class="pj-shot__title">${esc(v.label)}</span>
            <span class="pj-shot__meta">${esc(cat)} · ${esc(p.year)}</span>
          </a>
        </li>`).join('\n');

  // Les photos : une grille ; un clic ouvre la visionneuse plein écran (js/main.js)
  const photoItems = photos.map((ph, k) => `        <li data-reveal style="--d:${(Math.min(k % 6, 5) * 0.05).toFixed(2)}s">
          <a class="pj-photo" href="/${esc(ph.src)}" data-photo="${k}" data-w="${ph.w}" data-h="${ph.h}" data-cursor="${t.zoom}">
            <img src="/${esc(ph.src)}" alt="${esc(t.photoAlt(name, k + 1))}" width="${ph.w}" height="${ph.h}" loading="${k < 4 ? 'eager' : 'lazy'}" decoding="async">
          </a>
        </li>`).join('\n');

  const heroMedia = p.preview
    ? `<video class="hero__video" muted loop playsinline preload="none" poster="/${esc(p.cover)}" src="/${esc(p.preview)}"></video>`
    : `<img class="hero__video" src="/${esc(p.cover)}" alt="">`;

  const navDesk = t.nav.map(([id, label], k) => `      <a href="${t.home}#${id}" data-hover-scramble><i>${pad(k + 1)}</i><span data-scramble>${label}</span></a>`).join('\n');
  const navMob = t.nav.map(([id, label], k) => `      <a href="${t.home}#${id}"><i>${pad(k + 1)}</i>${label}</a>`).join('\n');
  const langLinks = lang === 'fr'
    ? `      <a href="/${projectPath(p, 'fr')}" hreflang="fr" lang="fr" aria-current="true"><span class="sr-only">Français</span><span aria-hidden="true">FR</span></a>
      <a href="/${projectPath(p, 'en')}" hreflang="en" lang="en"><span class="sr-only">English</span><span aria-hidden="true">EN</span></a>`
    : `      <a href="/${projectPath(p, 'fr')}" hreflang="fr" lang="fr"><span class="sr-only">Français</span><span aria-hidden="true">FR</span></a>
      <a href="/${projectPath(p, 'en')}" hreflang="en" lang="en" aria-current="true"><span class="sr-only">English</span><span aria-hidden="true">EN</span></a>`;

  return `<!doctype html>
<!-- FICHIER FABRIQUÉ : ne pas le modifier à la main. Source : data/portfolio.json, script : tools/build-projects.mjs. -->
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  ${B.csp}
  <meta name="referrer" content="strict-origin-when-cross-origin">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(plain)} · BORDZZ</title>
  <meta name="description" content="${esc(desc)}">
  <meta name="theme-color" content="#121212">
  <link rel="canonical" href="${url}">
  <link rel="alternate" hreflang="fr" href="${SITE}/${projectPath(p, 'fr')}">
  <link rel="alternate" hreflang="en" href="${SITE}/${projectPath(p, 'en')}">
  <link rel="alternate" hreflang="x-default" href="${SITE}/${projectPath(p, 'fr')}">
  <meta property="og:type" content="${vids.length ? 'video.other' : 'website'}">
  <meta property="og:site_name" content="BORDZZ">
  <meta property="og:locale" content="${t.locale}">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${esc(plain)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:image" content="${abs(p.cover)}">
${vids.length ? `  <meta property="og:video" content="${abs(vids[0].src)}">
  <meta property="og:video:type" content="video/mp4">
` : ''}  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(plain)}">
  <meta name="twitter:description" content="${esc(desc)}">
  <meta name="twitter:image" content="${abs(p.cover)}">
  <script type="application/ld+json">
${ldText}
  </script>
  <link rel="icon" href="/assets/logo/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="/${B.font}">
  <link rel="stylesheet" href="/${B.css}">

${B.head}
  <script src="/js/config.js?v=2026-12-03" defer></script>
  <script src="/${B.js}" defer></script>
  <script src="/js/stats.js?v=2026-12-16" defer></script>
</head>
<body class="pj-page">
  <a class="skip" href="#main">${t.skip}</a>

${B.sprite}

  <header class="hd" data-tone="dark">
    <a class="hd__logo" href="${t.home}" aria-label="${t.homeLabel}">
      <svg viewBox="0 0 337.9 66.55" aria-hidden="true" focusable="false"><use href="#bz-wordmark-brackets"/></svg>
    </a>
    <nav class="hd__nav" aria-label="${t.navLabel}">
${navDesk}
    </nav>
    <nav class="hd__lang" aria-label="${t.langLabel}">
${langLinks}
    </nav>
    <button class="hd__burger" type="button" aria-expanded="false" aria-controls="menu">
      <span data-menu-label>${t.menu}</span><i aria-hidden="true"></i>
    </button>
  </header>

  <div class="menu" id="menu" data-tone="dark">
    <nav aria-label="${t.mobileNav}">
${navMob}
    </nav>
    <p class="menu__foot"><a href="mailto:contact@bordzz.fr">contact@bordzz.fr</a><a href="https://www.instagram.com/bordzz.prod/" target="_blank" rel="noopener">@bordzz.prod ↗</a></p>
  </div>

  <main id="main">

    <!-- ============ HERO : l'aperçu du projet dans le viseur ============ -->
    <section class="hero pj-hero" id="top" data-tone="dark" aria-labelledby="pj-title">
      <div class="hero__media" aria-hidden="true">
        ${heroMedia}
        <div class="hero__shade"></div>
        <div class="hero__dim"></div>
      </div>

      <div class="hud" aria-hidden="true">
        <span class="crop crop--tl"></span><span class="crop crop--tr"></span><span class="crop crop--bl"></span><span class="crop crop--br"></span>
        <div class="hud__top">
          <span class="hud__rec"><i></i><b data-rec-label>REC</b></span>
          <span class="hud__tc" data-hero-tc>00:00:00:00</span>
        </div>
      </div>

      <div class="hero__content">
        <nav class="pj-crumbs" aria-label="${t.crumbs}"><a href="${t.home}">BORDZZ</a><i>/</i><a href="${t.home}#projets">${t.projectsWord}</a><i>/</i><span aria-current="page">${esc(name)}</span></nav>

        <div class="hero__bottom">
          <div class="hero__intro">
            <p class="pj-hero__meta"><span>(${n})</span><span>${esc(cat)}</span><span>${esc(p.year)}</span>${counts.map((c) => `<span>${c}</span>`).join('')}</p>
            <h1 class="pj-hero__title display" id="pj-title" data-reveal data-split>${esc(name)}</h1>
${kind ? `            <p class="pj-hero__kind display">${esc(kind)}</p>\n` : ''}${about ? `            <p class="hero__lede">${esc(about)}</p>\n` : ''}          </div>
          <div class="hero__actions">
${vids.length ? `            <a class="btn" href="/${esc(vids[0].src)}" data-play="0" data-cursor="${t.play}" data-magnetic>
              <span class="btn__dot" aria-hidden="true"></span>
              <span class="btn__label">${many ? t.watchMany : t.watch}</span>
              <span class="btn__arrow" aria-hidden="true">▶</span>
            </a>
` : ''}${photos.length ? `            <a class="${vids.length ? 'chip' : 'btn'}" href="#photos" data-cursor="${t.seePhotos.split(' ').pop()}"${vids.length ? '' : ' data-magnetic'}>${vids.length ? t.seePhotos : `
              <span class="btn__dot" aria-hidden="true"></span>
              <span class="btn__label">${t.seePhotos}</span>
              <span class="btn__arrow" aria-hidden="true">↓</span>
            `}</a>
` : ''}${p.preview ? `            <button class="hero__toggle" type="button" data-video-toggle>
              <span aria-hidden="true" data-toggle-icon>❚❚</span> <span data-toggle-label>${t.pause}</span>
            </button>
` : ''}
          </div>
        </div>
      </div>
    </section>

    <div class="strip" aria-hidden="true">
      <div class="strip__track" data-marquee="-1">
        <div class="strip__group">
${strip}
        </div>
      </div>
    </div>

${vids.length ? `    <!-- ============ VIDÉOS ============ -->
    <div class="anchor" id="videos" aria-hidden="true"></div>
    <section class="sec pj-videos stack" data-tone="dark" aria-labelledby="videos-title">
      <header class="sec__head" data-reveal>
        <span class="sec__num">${num()}</span>
        <h2 class="sec__title" id="videos-title" data-scramble data-scramble-in>${t.secVideos(vids.length)}</h2>
        <span class="sec__rule"></span>
      </header>
      <ol class="pj-shots${many ? '' : ' pj-shots--one'}">
${shots}
      </ol>
    </section>
` : ''}${photos.length ? `
    <!-- ============ PHOTOS ============ -->
    <div class="anchor" id="photos" aria-hidden="true"></div>
    <section class="sec pj-videos pj-photos-sec stack" data-tone="dark" aria-labelledby="photos-title">
      <header class="sec__head" data-reveal>
        <span class="sec__num">${num()}</span>
        <h2 class="sec__title" id="photos-title" data-scramble data-scramble-in>${t.secPhotos(photos.length)}</h2>
        <span class="sec__rule"></span>
      </header>
      <ol class="pj-photos" data-gallery>
${photoItems}
      </ol>
    </section>
` : ''}
    <!-- ============ 02 — FICHE ============ -->
    <div class="anchor" id="fiche" aria-hidden="true"></div>
    <section class="sec paper stack pj-sheet" data-tone="light" aria-labelledby="sheet-title">
      <header class="sec__head" data-reveal>
        <span class="sec__num">${num()}</span>
        <h2 class="sec__title" id="sheet-title" data-scramble data-scramble-in>${t.secSheet}</h2>
        <span class="sec__rule"></span>
      </header>
      <div class="pj-sheet__grid">
        <p class="pj-sheet__lead display" data-reveal data-split>${esc(name)}</p>
        <div class="pj-sheet__body">
${about ? `          <p class="pj-sheet__about" data-reveal>${esc(about)}</p>\n` : ''}          <dl class="facts__list" data-reveal>
            <div class="fact"><dt>${t.fProject}</dt><dd>${esc(p.title)}</dd></div>
            <div class="fact"><dt>${t.fType}</dt><dd>${esc(cat)}</dd></div>
            <div class="fact"><dt>${t.fYear}</dt><dd>${esc(p.year)}</dd></div>
${vids.length ? `            <div class="fact"><dt>${t.fVideos}</dt><dd>${many ? `${t.count(vids.length)} : ${vids.map((v) => esc(v.label)).join(', ')}` : t.count(1)}</dd></div>
` : ''}${photos.length ? `            <div class="fact"><dt>${t.fPhotos}</dt><dd>${t.countPh(photos.length)}</dd></div>
` : ''}            <div class="fact"><dt>${t.fBy}</dt><dd><a href="${t.home}">BORDZZ</a>, ${t.by}</dd></div>
          </dl>
        </div>
      </div>
      <div class="pj-cta" data-reveal>
        <p class="pj-cta__lead display">${t.ctaLead}</p>
        <p class="pj-cta__sub">${t.ctaSub}</p>
        <div class="pj-cta__row">
          <a class="btn btn--ink" href="${t.contact}" data-cursor="${lang === 'fr' ? 'Écrire' : 'Write'}" data-magnetic><span class="btn__dot" aria-hidden="true"></span><span class="btn__label">${t.ctaBtn}</span><span class="btn__arrow" aria-hidden="true">→</span></a>
          <a class="chip chip--ink" href="mailto:contact@bordzz.fr">contact@bordzz.fr</a>
          <button class="chip chip--ink" type="button" data-copy="contact@bordzz.fr">${t.copy}</button>
        </div>
      </div>
    </section>

    <!-- ============ 03 — TOUS LES PROJETS ============ -->
    <div class="anchor" id="projets" aria-hidden="true"></div>
    <section class="sec work stack" data-tone="dark" aria-labelledby="work-title">
      <div class="work__bg" aria-hidden="true"><video muted loop playsinline preload="none"></video></div>
      <header class="sec__head" data-reveal>
        <span class="sec__num">${num()}</span>
        <h2 class="sec__title" id="work-title" data-scramble data-scramble-in>${t.secAll}</h2>
        <span class="sec__rule"></span>
      </header>
      <div class="work__bar" data-reveal>
        <span></span>
        <div class="views" role="group" aria-label="${t.viewsLabel}">
          <button class="chip" type="button" data-view="list" aria-pressed="true">${t.list}</button>
          <button class="chip" type="button" data-view="grid" aria-pressed="false">${t.grid}</button>
        </div>
      </div>
      <div class="work__cols" aria-hidden="true">
        ${t.cols.map((c) => `<span>${c}</span>`).join('')}
      </div>
      <ul class="projects" data-view="list">
${listHtml(p, lang)}      </ul>
    </section>
  </main>

  <footer class="ft paper" data-tone="light">
    <svg class="ft__word" viewBox="0 0 294 30" aria-hidden="true" focusable="false" data-ftword><use href="#bz-wordmark"/></svg>
    <div class="ft__row">
      <span>${t.ft}</span>
      <a href="https://www.instagram.com/bordzz.prod/" target="_blank" rel="noopener">Instagram ↗</a>
      <a href="#top">${t.top}</a>
    </div>
  </footer>

  <a class="fab" href="${t.contact}" data-fab data-cursor="${lang === 'fr' ? 'Devis' : 'Quote'}"><span class="btn__dot" aria-hidden="true"></span><span>${t.ctaBtn}</span><span class="fab__arrow" aria-hidden="true">→</span></a>

${B.player}
</body>
</html>
`;
}

/* ------------------------------------------------- écriture */
const ids = new Set(projects.map((p) => p.id));
for (const lang of Object.keys(L)) {
  const dir = WORDS[lang].dir;
  mkdirSync(`${root}${dir}`, { recursive: true });
  for (const d of readdirSync(`${root}${dir}`, { withFileTypes: true })) {
    if (d.isDirectory() && !ids.has(d.name)) rmSync(`${root}${dir}/${d.name}`, { recursive: true });
  }
  projects.forEach((p, i) => {
    if (!/^[a-z0-9-]+$/.test(p.id)) throw new Error(`Identifiant de projet invalide : ${p.id}`);
    mkdirSync(`${root}${dir}/${p.id}`, { recursive: true });
    writeFileSync(`${root}${dir}/${p.id}/index.html`, page(p, i, lang));
  });
}

// Listes entre repères (sitemap.xml, llms.txt)
function between(file, start, end, body) {
  const path = `${root}${file}`;
  if (!existsSync(path)) return;
  const s = readFileSync(path, 'utf8');
  const a = s.indexOf(start); const b = s.indexOf(end);
  if (a < 0 || b < a) throw new Error(`Repères ${start} … ${end} introuvables dans ${file}`);
  writeFileSync(path, `${s.slice(0, a + start.length)}\n${body}${s.slice(b)}`);
}
const lastmod = changed('data/portfolio.json');
between('sitemap.xml', '<!-- projets:start -->', '<!-- projets:end -->',
  projects.flatMap((p) => ['fr', 'en'].map((lang) => `  <url>
    <loc>${SITE}/${projectPath(p, lang)}</loc>
    <lastmod>${lastmod}</lastmod>
    <xhtml:link rel="alternate" hreflang="fr" href="${SITE}/${projectPath(p, 'fr')}"/>
    <xhtml:link rel="alternate" hreflang="en" href="${SITE}/${projectPath(p, 'en')}"/>
  </url>
`)).join('') + '  ');
between('llms.txt', '<!-- projets:start -->', '<!-- projets:end -->',
  projects.map((p) => `- [${p.title}](${SITE}/${projectPath(p, 'fr')})${p.about ? ` : ${p.about}` : ''} (English: ${SITE}/${projectPath(p, 'en')})\n`).join(''));

console.log(`✓ ${projects.length} projets × 2 langues : pages fabriquées dans /projets/ et /projects/`);
