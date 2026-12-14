// ==========================================================================
// BORDZZ — fabrique une page par projet (projets/<id>/index.html → bordzz.fr/projets/<id>/)
//
//   node tools/build-projects.mjs
//
// Source : data/portfolio.json (géré depuis l'espace, onglet Portfolio).
// Le script :
//   - écrit une page par projet (vidéos, texte, données structurées VideoObject) ;
//   - efface la page d'un projet retiré du portfolio ;
//   - met à jour la liste des pages dans sitemap.xml et dans llms.txt (entre les repères).
// Il tourne aussi tout seul sur GitHub (.github/workflows/pages-projets.yml) à chaque
// publication du portfolio : rien à faire à la main.
// Les pages ne se modifient jamais à la main : modifier ce script, puis le relancer.
// ==========================================================================
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WORDS } from '../supabase/functions/portfolio/index.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const SITE = 'https://bordzz.fr';
const DIR = 'projets';
const CSS_V = '2026-12-14';
const { projects } = JSON.parse(readFileSync(`${root}data/portfolio.json`, 'utf8'));

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const abs = (p) => `${SITE}/${String(p).replace(/^\//, '')}`;
const url = (p) => `${SITE}/${DIR}/${p.id}/`;
const cat = (p) => WORDS.fr.cats[p.category] || p.category;
const split = (t) => { const [a, b] = String(t).split(' // '); return { name: a.trim(), kind: (b || '').trim() }; };
const plain = (p) => { const { name: n, kind: k } = split(p.title); return k ? `${n} — ${k}` : n; };

// Date de mise en ligne d'une vidéo : son premier enregistrement dans le dépôt (sinon aujourd'hui)
const today = new Date().toISOString().slice(0, 10);
function uploaded(file) {
  try {
    const out = execFileSync('git', ['log', '--diff-filter=A', '--follow', '--format=%as', '--', file], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    return out.at(-1) || today;
  } catch { return today; }
}
// Dernière modification du portfolio (pour le sitemap)
function changed(file) {
  try { return execFileSync('git', ['log', '-1', '--format=%as', '--', file], { cwd: root, encoding: 'utf8' }).trim() || today; } catch { return today; }
}

const CSP = "default-src 'self'; script-src 'self' https://gc.zgo.at/count.v4.js; style-src 'self'; img-src 'self' data: https://bordzz.goatcounter.com; media-src 'self'; font-src 'self'; connect-src 'self' https://bordzz.goatcounter.com; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests";

function page(p, i) {
  const { name: pname } = split(p.title);
  const title = `${plain(p)} · BORDZZ`;
  const desc = p.about || `${p.title}, vidéo réalisée par BORDZZ, association de production vidéo.`;
  const poster = (v) => v.poster || p.cover;
  const vids = p.videos.map((v) => ({ ...v, date: uploaded(v.src), label: v.title || split(p.title).kind || 'Vidéo' }));
  const others = projects.filter((o) => o.id !== p.id);

  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      ...vids.map((v, k) => ({
        '@type': 'VideoObject',
        '@id': `${url(p)}#video-${k + 1}`,
        name: vids.length > 1 ? `${pname} — ${v.label}` : plain(p),
        description: desc,
        thumbnailUrl: abs(poster(v)),
        contentUrl: abs(v.src),
        uploadDate: v.date,
        inLanguage: 'fr',
        genre: cat(p),
        creator: { '@id': `${SITE}/#org` },
        publisher: { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'BORDZZ', url: `${SITE}/`, logo: { '@type': 'ImageObject', url: `${SITE}/assets/logo/bordzz-square.png`, width: 512, height: 512 } },
      })),
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'BORDZZ', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'Projets', item: `${SITE}/#projets` },
          { '@type': 'ListItem', position: 3, name: plain(p), item: url(p) },
        ],
      },
    ],
  };
  const ldText = JSON.stringify(ld, null, 2).replace(/</g, '\\u003c').split('\n').map((l) => `  ${l}`).join('\n');

  const players = vids.map((v, k) => `      <figure class="pj__video">
        <video controls playsinline preload="${k ? 'none' : 'metadata'}" poster="/${esc(poster(v))}" src="/${esc(v.src)}"></video>
${vids.length > 1 ? `        <figcaption><span>${String(k + 1).padStart(2, '0')}</span> ${esc(v.label)}</figcaption>\n` : ''}      </figure>`).join('\n');

  return `<!doctype html>
<!-- FICHIER FABRIQUÉ : ne pas le modifier à la main. Source : data/portfolio.json, script : tools/build-projects.mjs. -->
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${CSP}">
  <meta name="referrer" content="strict-origin-when-cross-origin">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}">
  <meta name="theme-color" content="#121212">
  <link rel="canonical" href="${url(p)}">
  <meta property="og:type" content="video.other">
  <meta property="og:site_name" content="BORDZZ">
  <meta property="og:locale" content="fr_FR">
  <meta property="og:url" content="${url(p)}">
  <meta property="og:title" content="${esc(plain(p))}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:image" content="${abs(p.cover)}">
  <meta property="og:video" content="${abs(vids[0].src)}">
  <meta property="og:video:type" content="video/mp4">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(plain(p))}">
  <meta name="twitter:description" content="${esc(desc)}">
  <meta name="twitter:image" content="${abs(p.cover)}">
  <script type="application/ld+json">
${ldText}
  </script>
  <link rel="icon" href="/assets/logo/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="/css/projet.css?v=${CSS_V}">
  <script src="/js/config.js?v=2026-12-03" defer></script>
  <script src="/js/stats.js?v=2026-12-03" defer></script>
</head>
<body>
  <header class="pj__hd">
    <a class="pj__logo" href="/" aria-label="BORDZZ, accueil">[BORDZZ]</a>
    <a class="pj__back" href="/#projets">← Tous les projets</a>
  </header>

  <main class="pj">
    <nav class="pj__crumbs" aria-label="Fil d'Ariane"><a href="/">BORDZZ</a> / <a href="/#projets">Projets</a> / <span aria-current="page">${esc(pname)}</span></nav>
    <p class="pj__n">(${String(i + 1).padStart(3, '0')}) · ${esc(cat(p))} · ${esc(p.year)}</p>
    <h1 class="pj__title">${esc(pname)}<span>${esc(split(p.title).kind)}</span></h1>
${p.about ? `    <p class="pj__about">${esc(p.about)}</p>\n` : ''}
    <div class="pj__videos${vids.length > 1 ? ' pj__videos--many' : ''}">
${players}
    </div>

    <dl class="pj__facts">
      <div><dt>Projet</dt><dd>${esc(p.title)}</dd></div>
      <div><dt>Type</dt><dd>${esc(cat(p))}</dd></div>
      <div><dt>Année</dt><dd>${esc(p.year)}</dd></div>
      <div><dt>Vidéos</dt><dd>${vids.length > 1 ? `${vids.length} vidéos : ${vids.map((v) => esc(v.label)).join(', ')}` : '1 vidéo'}</dd></div>
      <div><dt>Réalisation</dt><dd><a href="/">BORDZZ</a>, association loi 1901 de production vidéo</dd></div>
    </dl>

    <section class="pj__cta" aria-labelledby="cta-title">
      <h2 id="cta-title">Un événement à filmer&nbsp;?</h2>
      <p>Aftermovies, clips, festivals, concerts, sport, partout en francophonie. Devis gratuit, réponse sous 48&nbsp;h.</p>
      <p><a class="pj__btn" href="/#contact">Demander un devis →</a> <a href="mailto:contact@bordzz.fr">contact@bordzz.fr</a></p>
    </section>
${others.length ? `
    <nav class="pj__more" aria-labelledby="more-title">
      <h2 id="more-title">Autres projets</h2>
      <ul>
${others.map((o) => `        <li><a href="/${DIR}/${esc(o.id)}/"><span>${esc(o.title)}</span><span>${esc(cat(o))} · ${esc(o.year)}</span></a></li>`).join('\n')}
      </ul>
    </nav>
` : ''}  </main>

  <footer class="pj__ft">© ${today.slice(0, 4)} BORDZZ — association de production vidéo · <a href="/">bordzz.fr</a> · <a href="https://www.instagram.com/bordzz.prod/" rel="noopener">Instagram</a></footer>
</body>
</html>
`;
}

// 1. Pages
mkdirSync(`${root}${DIR}`, { recursive: true });
const ids = new Set(projects.map((p) => p.id));
for (const d of readdirSync(`${root}${DIR}`, { withFileTypes: true })) {
  if (d.isDirectory() && !ids.has(d.name)) rmSync(`${root}${DIR}/${d.name}`, { recursive: true });
}
projects.forEach((p, i) => {
  if (!/^[a-z0-9-]+$/.test(p.id)) throw new Error(`Identifiant de projet invalide : ${p.id}`);
  mkdirSync(`${root}${DIR}/${p.id}`, { recursive: true });
  writeFileSync(`${root}${DIR}/${p.id}/index.html`, page(p, i));
});

// 2. Listes entre repères (sitemap.xml, llms.txt)
function between(file, start, end, body) {
  const path = `${root}${file}`;
  if (!existsSync(path)) return;
  const s = readFileSync(path, 'utf8');
  const a = s.indexOf(start); const b = s.indexOf(end);
  if (a < 0 || b < a) throw new Error(`Repères ${start} … ${end} introuvables dans ${file}`);
  writeFileSync(path, `${s.slice(0, a + start.length)}\n${body}${s.slice(b)}`);
}
between('sitemap.xml', '<!-- projets:start -->', '<!-- projets:end -->',
  projects.map((p) => `  <url>\n    <loc>${url(p)}</loc>\n    <lastmod>${changed('data/portfolio.json')}</lastmod>\n  </url>\n`).join('') + '  ');
between('llms.txt', '<!-- projets:start -->', '<!-- projets:end -->',
  projects.map((p) => `- [${p.title}](${url(p)})${p.about ? ` : ${p.about}` : ''}\n`).join(''));

console.log(`✓ ${projects.length} pages projet fabriquées dans /${DIR}/`);
