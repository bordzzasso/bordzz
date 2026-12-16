// @ts-nocheck  (code écrit en JavaScript simple : Deno ne doit pas exiger de types stricts)
// ==========================================================================
// BORDZZ — fonction « portfolio » (Supabase Edge Function)
//
// Publie le portfolio du site depuis l'espace équipe, sans toucher au code :
// elle écrit sur GitHub (data/portfolio.json, la liste des projets dans
// index.html et dans sa version anglaise en.html, les vidéos et les images),
// en un seul enregistrement (commit).
// GitHub Pages remet le site à jour une minute plus tard.
//
// À coller dans Supabase → Edge Functions → Deploy a new function → Via Editor,
// sous le nom « portfolio ». Secret à ajouter (Edge Functions → Secrets) :
//   GITHUB_TOKEN = une clé GitHub « fine-grained » limitée au dépôt
//                  bordzzasso/bordzz, avec Contents : Read and write.
//
// Qui peut l'utiliser : seulement l'équipe BORDZZ connectée (vérifié par la
// base : public.is_team()). La clé GitHub ne quitte jamais ce serveur.
// Si l'écran Portfolio dit que la fonction « refuse la connexion » (erreur 401),
// ouvrez la fonction dans Supabase et désactivez « Verify JWT » : la fonction
// vérifie déjà elle-même, par la base, que la personne fait partie de l'équipe.
// Quand la clé GitHub expire, l'écran le dit : en créer une nouvelle et
// remplacer le secret GITHUB_TOKEN.
//
// Actions (POST, JSON) :
//   { action: 'list' }                         → { projects, base }
//   { action: 'stage', path, kind }            → { blob, size }   (kind : video, preview, image, photo)
//        (prend un fichier déposé dans le stockage « portfolio-inbox », le
//         vérifie, l'envoie sur GitHub et l'efface du stockage)
//   { action: 'save', base, projects }         → { ok, commit, message }
// ==========================================================================

export const OWNER = 'bordzzasso';
export const REPO = 'bordzz';
export const BRANCH = 'main';
export const JSON_PATH = 'data/portfolio.json';
export const HTML_PATH = 'index.html';
// Version anglaise (bordzz.fr/en) : même liste, quelques mots traduits. Si le fichier n'existe pas, on l'ignore.
export const HTML_EN_PATH = 'en.html';
export const BUCKET = 'portfolio-inbox';
export const AUTHOR_EMAIL = '360631064+bordzzasso@users.noreply.github.com';
const PUBLISHABLE_KEY = 'sb_publishable_UoXdh83BVdcrNAyElKsNZg_bumTt2WS';

export const CATEGORIES = { aftermovie: 'Aftermovie', clip: 'Clip', festival: 'Festival', concert: 'Concert', sport: 'Sport', photo: 'Photo' };
// Les mots de la liste selon la langue de la page
export const WORDS = {
  fr: { play: 'Lecture', view: 'Voir', dir: 'projets', cats: CATEGORIES },
  en: { play: 'Play', view: 'View', dir: 'projects', cats: { ...CATEGORIES, clip: 'Music video' } },
};
// Adresse de la page d'un projet (fabriquée par tools/build-projects.mjs) : projets/<id>/ (fr), projects/<id>/ (en)
export const projectPath = (p, lang = 'fr') => `${(WORDS[lang] || WORDS.fr).dir}/${p.id}/`;
const MB = 1048576;
export const LIMITS = { video: 25 * MB, preview: 4 * MB, image: 3 * MB, photo: 4 * MB };
// Photos d'un projet : 60 au plus (projet mixte vidéos + photos, ou 100 % photo)
export const MAX_PHOTOS = 60;
const VIDEO_DIR = 'assets/video/projects/';
const IMG_DIR = 'assets/img/projects/';
const START = '<!-- portfolio:start -->';
const END = '<!-- portfolio:end -->';

// Seul bordzz.fr peut appeler la fonction depuis un navigateur
const ORIGINS = ['https://bordzz.fr', 'https://www.bordzz.fr'];
const MAX_BODY = 512 * 1024;
export function corsFor(origin) {
  return {
    'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  };
}

export class Oops extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/* ---------------------------------------------------------------- outils */

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function slugify(s, fallback = 'projet') {
  const out = String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' et ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return out || fallback;
}

const isExternal = (u) => /^https:\/\/(www\.)?(youtube\.com|youtu\.be|vimeo\.com|player\.vimeo\.com)\/[^\s"<>]+$/i.test(String(u || ''));
const isManaged = (p) => typeof p === 'string' && (p.startsWith(VIDEO_DIR) || p.startsWith(IMG_DIR)) && !p.includes('..');

function b64encode(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64decodeText(b64) {
  const bin = atob(String(b64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

// Le fichier est-il bien ce qu'il prétend être ? (MP4 : « ftyp » ; JPEG : FF D8 FF)
export function looksLike(kind, bytes) {
  if (kind === 'image' || kind === 'photo') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return bytes.length > 12 && String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]) === 'ftyp';
}

/* ------------------------------------------------- rendu de la liste HTML */

// Reproduit exactement le balisage de index.html (une carte par projet) ; lang 'en' pour en.html
export function renderProjects(projects, lang = 'fr') {
  const w = WORDS[lang] || WORDS.fr;
  return projects.map((p, i) => {
    const v0 = (p.videos || [])[0];
    const nPhotos = (p.photos || []).length;
    const media = p.preview
      ? `<video src="${esc(p.preview)}" poster="${esc(p.cover)}" muted loop playsinline preload="none"></video>`
      : `<img src="${esc(p.cover)}" alt="" loading="lazy">`;
    let reel = '';
    if ((p.videos || []).length > 1) {
      reel = '          <ol class="project__reel" hidden>\n'
        + p.videos.map((v) => `            <li><a href="${esc(v.src)}"${v.poster ? ` data-poster="${esc(v.poster)}"` : ''}>${esc(v.title)}</a></li>\n`).join('')
        + '          </ol>\n';
    }
    // Le contexte du projet (pour qui, ce qu'on a fait), affiché sous la vidéo dans le lecteur
    const aboutText = lang === 'en' ? p.about_en : p.about;
    const about = aboutText ? `          <p class="project__about" hidden>${esc(aboutText)}</p>\n` : '';
    return `        <li class="project" data-category="${esc(p.category)}" data-reveal>\n`
      // Un clic mène à la page du projet ; data-video sert au lecteur (liens « moment précis » #p=…)
      // (projet 100 % photo : pas de data-video, data-photos = nombre de photos)
      + `          <a class="project__link" href="${esc(projectPath(p, lang))}"${v0 ? ` data-video="${esc(v0.src)}"` : ''}${nPhotos ? ` data-photos="${nPhotos}"` : ''} data-cursor="${w.view}">\n`
      + `            <span class="project__n">${String(i + 1).padStart(3, '0')}</span>\n`
      + `            <span class="project__media">${media}</span>\n`
      + `            <span class="project__title" data-split>${esc(p.title)}</span>\n`
      + `            <span class="project__cat">${esc(w.cats[p.category])}</span>\n`
      + `            <span class="project__year">${esc(p.year)}</span>\n`
      + '          </a>\n'
      + reel
      + about
      + '        </li>\n';
  }).join('');
}

export function injectProjects(html, projects, lang = 'fr') {
  const a = html.indexOf(START);
  const b = html.indexOf(END);
  if (a < 0 || b < a) throw new Oops(500, `Repères du portfolio introuvables dans ${lang === 'en' ? HTML_EN_PATH : HTML_PATH}.`);
  return `${html.slice(0, a + START.length)}\n${renderProjects(projects, lang)}        ${html.slice(b)}`;
}

export function portfolioJson(projects) {
  return `${JSON.stringify({
    _info: 'Portfolio du site. Géré depuis bordzz.fr/espace/?portfolio : la liste de index.html est réécrite à chaque publication.',
    projects,
  }, null, 2)}\n`;
}

/* ------------------------------------------------- vérification d'un envoi */

// Fichiers du dépôt utilisés par une liste de projets
export function managedRefs(projects) {
  const set = new Set();
  for (const p of projects || []) {
    for (const f of [p.cover, p.preview, ...(p.videos || []).flatMap((v) => [v.src, v.poster]), ...(p.photos || []).map((ph) => ph.src)]) if (isManaged(f)) set.add(f);
  }
  return set;
}

// Vérifie la liste envoyée par le navigateur et décide des chemins des nouveaux fichiers.
// Une valeur de fichier est : un chemin déjà utilisé, un lien YouTube/Vimeo (vidéo seulement),
// { blob: '<sha>' } (fichier tout juste envoyé par « stage »), ou null (aperçu, image d'une vidéo).
export function prepare(input, oldProjects) {
  if (!Array.isArray(input)) throw new Oops(400, 'Liste de projets manquante.');
  if (input.length > 80) throw new Oops(400, 'Trop de projets (80 au maximum).');
  const oldRefs = managedRefs(oldProjects);
  const oldIds = new Set((oldProjects || []).map((p) => p.id));
  const usedIds = new Set();
  const writes = new Map(); // chemin → sha
  const SHA = /^[0-9a-f]{40}$/;

  const file = (val, kind, path, label) => {
    if (val == null || val === '') return null;
    if (typeof val === 'object') {
      if (!SHA.test(String(val.blob || ''))) throw new Oops(400, `${label} : fichier invalide.`);
      if (writes.has(path)) throw new Oops(400, `${label} : deux fichiers au même endroit (${path}).`);
      writes.set(path, val.blob);
      return path;
    }
    if (kind === 'video' && isExternal(val)) return val;
    if (!oldRefs.has(val)) throw new Oops(400, `${label} : fichier inconnu (${String(val).slice(0, 80)}).`);
    return val;
  };

  const projects = input.map((p, i) => {
    const label = `Projet n°${i + 1}`;
    const title = String(p?.title || '').trim().replace(/\s+/g, ' ');
    if (!title || title.length > 120) throw new Oops(400, `${label} : il faut un titre (120 caractères au plus).`);
    if (!Object.hasOwn(CATEGORIES, p.category)) throw new Oops(400, `${label} : catégorie inconnue.`);
    const year = String(p.year || '').trim();
    if (!/^(19|20)\d{2}$/.test(year)) throw new Oops(400, `${label} : année invalide.`);
    // Un projet existant garde son identifiant (et donc ses fichiers) ; un nouveau en reçoit un,
    // tiré du titre, qui ne reprend jamais celui d'un projet existant
    let id = String(p.id || '');
    if (!oldIds.has(id) || usedIds.has(id)) {
      const base = slugify(title);
      id = base;
      for (let k = 2; oldIds.has(id) || usedIds.has(id); k += 1) id = `${base}-${k}`;
    }
    usedIds.add(id);

    const vids = Array.isArray(p.videos) ? p.videos : [];
    const phs = Array.isArray(p.photos) ? p.photos : [];
    if (vids.length > 20) throw new Oops(400, `${label} : 20 vidéos au plus.`);
    if (phs.length > MAX_PHOTOS) throw new Oops(400, `${label} : ${MAX_PHOTOS} photos au plus.`);
    if (!vids.length && !phs.length) throw new Oops(400, `${label} : il faut au moins une vidéo ou une photo.`);
    const multi = vids.length > 1;
    const usedV = new Set();
    const videos = vids.map((v, j) => {
      const vt = String(v?.title || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      if (multi && !vt) throw new Oops(400, `${label}, vidéo ${j + 1} : il faut un titre (il s'affiche dans le carrousel).`);
      let vs = multi ? slugify(vt, `video-${j + 1}`) : id;
      for (let k = 2; usedV.has(vs); k += 1) vs = `${slugify(vt, `video-${j + 1}`)}-${k}`;
      usedV.add(vs);
      const src = file(v?.src, 'video', multi ? `${VIDEO_DIR}${id}/${vs}.mp4` : `${VIDEO_DIR}${id}.mp4`, `${label}, vidéo ${j + 1}`);
      if (!src) throw new Oops(400, `${label}, vidéo ${j + 1} : il manque la vidéo.`);
      const poster = multi ? file(v?.poster, 'image', `${IMG_DIR}${id}/${vs}.jpg`, `${label}, vignette de la vidéo ${j + 1}`) : null;
      return { title: multi ? vt : '', src, poster };
    });
    // Photos : un nom tiré du contenu du fichier (stable, jamais deux fois le même)
    const usedP = new Set();
    const photos = phs.map((ph, j) => {
      const lab = `${label}, photo ${j + 1}`;
      const val = ph?.src;
      const name = val && typeof val === 'object' ? String(val.blob || '').slice(0, 12) : '';
      const src = file(val, 'image', `${IMG_DIR}${id}/photos/${name}.jpg`, lab);
      if (!src) throw new Oops(400, `${lab} : il manque le fichier.`);
      if (usedP.has(src)) throw new Oops(400, `${lab} : cette photo est déjà dans le projet.`);
      usedP.add(src);
      const dim = (n) => { const x = Math.round(Number(n)); return x >= 1 && x <= 20000 ? x : null; };
      const pw = dim(ph?.w);
      const phh = dim(ph?.h);
      if (!pw || !phh) throw new Oops(400, `${lab} : dimensions manquantes.`);
      return { src, w: pw, h: phh };
    });
    const cover = file(p.cover, 'image', `${IMG_DIR}${id}.jpg`, `${label}, vignette`);
    if (!cover) throw new Oops(400, `${label} : il manque la vignette.`);
    const preview = !videos.length ? null : file(p.preview, 'preview', multi ? `${VIDEO_DIR}${id}/preview.mp4` : `${VIDEO_DIR}${id}-preview.mp4`, `${label}, aperçu`);
    const text = (v, what) => {
      const t = String(v || '').trim().replace(/\s+/g, ' ');
      if (t.length > 400) throw new Oops(400, `${label} : ${what} trop long (400 caractères au plus).`);
      return t || undefined;
    };
    const about = text(p.about, 'texte de présentation');
    const about_en = text(p.about_en, 'texte en anglais');
    return { id, title, category: p.category, year, cover, preview, videos, ...(photos.length ? { photos } : {}), about, about_en };
  });

  const newRefs = managedRefs(projects);
  const removed = [...oldRefs].filter((f) => !newRefs.has(f) && !writes.has(f));
  return { projects, writes, removed };
}

// Résumé lisible des changements (pour le message de l'enregistrement)
export function summarize(oldProjects, projects) {
  const before = new Map((oldProjects || []).map((p) => [p.id, p]));
  const after = new Map(projects.map((p) => [p.id, p]));
  const parts = [];
  const name = (p) => `« ${p.title} »`;
  const added = projects.filter((p) => !before.has(p.id));
  const gone = (oldProjects || []).filter((p) => !after.has(p.id));
  const changed = projects.filter((p) => before.has(p.id) && JSON.stringify(before.get(p.id)) !== JSON.stringify(p));
  if (added.length) parts.push(`ajout de ${added.map(name).join(', ')}`);
  if (changed.length) parts.push(`modification de ${changed.map(name).join(', ')}`);
  if (gone.length) parts.push(`retrait de ${gone.map(name).join(', ')}`);
  const keptOld = (oldProjects || []).filter((p) => after.has(p.id)).map((p) => p.id).join(',');
  const keptNew = projects.filter((p) => before.has(p.id)).map((p) => p.id).join(',');
  if (keptOld !== keptNew) parts.push('nouvel ordre');
  return parts.length ? parts.join(' ; ') : 'aucun changement';
}

/* ---------------------------------------------------------------- GitHub */

export function github(token, { fetchFn = fetch, branch = BRANCH } = {}) {
  const call = async (method, path, body) => {
    const r = await fetchFn(`https://api.github.com/repos/${OWNER}/${REPO}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'bordzz-espace',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
    if (!r.ok) {
      const msg = (data && data.message) || `erreur ${r.status}`;
      if (r.status === 401) throw new Oops(502, 'GitHub refuse la clé (GITHUB_TOKEN) : elle a peut-être expiré.');
      if (r.status === 403 || r.status === 404) throw new Oops(502, `GitHub refuse l'accès (${msg}) : vérifiez que la clé a « Contents : Read and write » sur ${OWNER}/${REPO}.`);
      throw new Oops(502, `GitHub : ${msg}`);
    }
    return data;
  };
  return {
    call,
    async head() {
      const ref = await call('GET', `/git/ref/heads/${branch}`);
      const commit = await call('GET', `/git/commits/${ref.object.sha}`);
      return { commit: ref.object.sha, tree: commit.tree.sha };
    },
    async read(path, ref) {
      const f = await call('GET', `/contents/${path}?ref=${encodeURIComponent(ref)}`);
      return { sha: f.sha, text: b64decodeText(f.content) };
    },
    async blob(bytes) {
      const b = await call('POST', '/git/blobs', { content: b64encode(bytes), encoding: 'base64' });
      return b.sha;
    },
    async commit(head, entries, message, author) {
      const tree = await call('POST', '/git/trees', { base_tree: head.tree, tree: entries });
      const c = await call('POST', '/git/commits', { message, tree: tree.sha, parents: [head.commit], author });
      await call('PATCH', `/git/refs/heads/${branch}`, { sha: c.sha, force: false });
      return c.sha;
    },
  };
}

/* ---------------------------------------------------------------- actions */

export async function readPortfolio(gh, ref) {
  const f = await gh.read(JSON_PATH, ref);
  const data = JSON.parse(f.text);
  return { base: f.sha, projects: Array.isArray(data.projects) ? data.projects : [] };
}

// deps : { gh, storage: { download(path) → Uint8Array, remove(path) }, who: { name, email } }
export async function run(body, deps) {
  const { gh } = deps;
  const action = body && body.action;

  if (action === 'list') {
    const head = await gh.head();
    return readPortfolio(gh, head.commit);
  }

  if (action === 'stage') {
    const path = String(body.path || '');
    const kind = body.kind;
    if (!/^[0-9a-f-]{36}\/[a-z0-9-]{1,40}\.(mp4|jpg)$/.test(path)) throw new Oops(400, 'Chemin de dépôt invalide.');
    if (!Object.hasOwn(LIMITS, kind)) throw new Oops(400, 'Type de fichier inconnu.');
    if ((kind === 'image' || kind === 'photo') !== path.endsWith('.jpg')) throw new Oops(400, 'Extension inattendue.');
    const bytes = await deps.storage.download(path);
    try {
      if (!bytes || !bytes.length) throw new Oops(400, 'Fichier vide.');
      if (bytes.length > LIMITS[kind]) throw new Oops(400, `Fichier trop lourd (${Math.round(bytes.length / MB)} Mo, ${Math.round(LIMITS[kind] / MB)} Mo au plus).`);
      if (!looksLike(kind, bytes)) throw new Oops(400, kind === 'image' || kind === 'photo' ? 'Ce n\'est pas une image JPEG.' : 'Ce n\'est pas une vidéo MP4.');
      const blob = await gh.blob(bytes);
      return { blob, size: bytes.length };
    } finally {
      await deps.storage.remove(path).catch(() => {});
    }
  }

  if (action === 'save') {
    const head = await gh.head();
    const cur = await readPortfolio(gh, head.commit);
    if (body.base !== cur.base) throw new Oops(409, 'Le portfolio a été modifié entre-temps (par quelqu\'un d\'autre, ou dans un autre onglet). Rechargez la page : vos changements non publiés seront perdus.');
    const { projects, writes, removed } = prepare(body.projects, cur.projects);
    const summary = summarize(cur.projects, projects);
    if (summary === 'aucun changement') return { ok: true, commit: null, message: 'Rien à publier.' };
    const html = (await gh.read(HTML_PATH, head.commit)).text;
    // La version anglaise suit (si elle existe et porte les repères ; sinon la publication se fait quand même)
    const htmlEn = await gh.read(HTML_EN_PATH, head.commit).then((f) => f.text, () => null);
    const entries = [
      ...[...writes].map(([path, sha]) => ({ path, mode: '100644', type: 'blob', sha })),
      ...removed.map((path) => ({ path, mode: '100644', type: 'blob', sha: null })),
      { path: JSON_PATH, mode: '100644', type: 'blob', content: portfolioJson(projects) },
      { path: HTML_PATH, mode: '100644', type: 'blob', content: injectProjects(html, projects) },
    ];
    if (htmlEn && htmlEn.includes(START) && htmlEn.includes(END)) {
      entries.push({ path: HTML_EN_PATH, mode: '100644', type: 'blob', content: injectProjects(htmlEn, projects, 'en') });
    }
    const who = deps.who || {};
    const message = `Portfolio : ${summary}${who.name ? ` (par ${who.name})` : ''}`;
    // Le dépôt est public : jamais l'adresse personnelle de quelqu'un de l'équipe dans l'historique
    const author = { name: `${who.name || 'Équipe'} · espace BORDZZ`, email: AUTHOR_EMAIL, date: new Date().toISOString() };
    const commit = await gh.commit(head, entries, message, author);
    return { ok: true, commit, message };
  }

  throw new Oops(400, 'Action inconnue.');
}

/* --------------------------------------------------------- point d'entrée */

// Lit le corps de la demande en s'arrêtant dès qu'il dépasse la limite
export async function readLimited(req, max) {
  if (!req.body) return '';
  const reader = req.body.getReader();
  const dec = new TextDecoder();
  let size = 0;
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + dec.decode();
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Oops(413, 'Demande trop volumineuse.');
    }
    out += dec.decode(value, { stream: true });
  }
}

export async function handle(req) {
  const cors = corsFor(req.headers.get('Origin') || '');
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Méthode non autorisée.' }, 405);
  // Un appel venant d'un autre site est refusé (un navigateur envoie toujours son origine)
  const origin = req.headers.get('Origin');
  if (origin && !ORIGINS.includes(origin)) return json({ error: 'Origine non autorisée.' }, 403);
  // Pas de corps démesuré (la liste du portfolio tient en quelques dizaines de Ko)
  if (Number(req.headers.get('Content-Length') || 0) > MAX_BODY) return json({ error: 'Demande trop volumineuse.' }, 413);
  try {
    const auth = req.headers.get('Authorization') || '';
    if (!/^Bearer\s+\S+/.test(auth)) throw new Oops(401, 'Connectez-vous d\'abord.');
    const token = Deno.env.get('GITHUB_TOKEN');
    if (!token) throw new Oops(500, 'La clé GitHub (secret GITHUB_TOKEN) n\'est pas réglée dans Supabase.');
    // Version figée : une mise à jour piégée n'entre pas toute seule
    const { createClient } = await import('npm:@supabase/supabase-js@2.119.2');
    // Client « au nom de » la personne connectée : la base vérifie son jeton et ses droits
    const sb = createClient(Deno.env.get('SUPABASE_URL'), PUBLISHABLE_KEY, {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    // is_team() exige aussi la double authentification (code de l'appli) : un jeton sans ce code est refusé
    const team = await sb.rpc('is_team');
    if (team.error || team.data !== true) throw new Oops(403, 'Réservé à l\'équipe BORDZZ (avec le code de votre appli d\'authentification).');
    const { data: u } = await sb.auth.getUser(auth.replace(/^Bearer\s+/, ''));
    const email = String(u?.user?.email || '').toLowerCase();
    const { data: row } = await sb.from('team').select('name').eq('email', email).maybeSingle();
    // La taille annoncée peut mentir (ou manquer) : on mesure aussi ce qui arrive
    const raw = await readLimited(req, MAX_BODY);
    let body = null;
    try { body = JSON.parse(raw); } catch { /* « Action inconnue » plus bas */ }
    const result = await run(body, {
      gh: github(token),
      who: { name: row?.name || 'Équipe' },
      storage: {
        async download(path) {
          const { data, error } = await sb.storage.from(BUCKET).download(path);
          if (error || !data) throw new Oops(400, 'Fichier introuvable dans le dépôt temporaire (envoi interrompu ?).');
          return new Uint8Array(await data.arrayBuffer());
        },
        async remove(path) { await sb.storage.from(BUCKET).remove([path]); },
      },
    });
    return json(result);
  } catch (e) {
    if (e instanceof Oops) return json({ error: e.message }, e.status);
    // Le détail reste dans le journal de Supabase (Edge Functions → portfolio → Logs), pas dans la réponse
    console.error(e);
    return json({ error: 'Erreur inattendue. Réessayez ; si ça continue, regardez le journal de la fonction dans Supabase.' }, 500);
  }
}

if (globalThis.Deno && typeof Deno.serve === 'function') Deno.serve(handle);
