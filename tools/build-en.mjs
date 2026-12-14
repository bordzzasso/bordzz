// ==========================================================================
// BORDZZ — fabrique la version anglaise du site (en.html → bordzz.fr/en)
//
//   node tools/build-en.mjs
//
// en.html n'est jamais modifié à la main : on modifie index.html, puis on
// relance ce script. Chaque texte français de la page est remplacé par sa
// traduction (liste ci-dessous). Si un texte a changé dans index.html, le
// script s'arrête et dit lequel : il suffit d'ajuster la ligne ici.
// La liste des projets est fabriquée par le même code que la publication
// depuis l'espace (supabase/functions/portfolio), qui met aussi en.html à
// jour à chaque publication du portfolio.
// ==========================================================================
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderProjects, injectProjects } from '../supabase/functions/portfolio/index.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const SRC = `${root}index.html`;
const OUT = `${root}en.html`;

// [français, anglais, nombre d'apparitions attendues (1 par défaut)]
const T = [
  // ---- En-tête de page, partage
  ['<html lang="fr">', '<html lang="en">'],
  ['<title>BORDZZ — Association de production vidéo · Aftermovies, clips, festivals, concerts, sport</title>',
    '<title>BORDZZ — Video production collective · Aftermovies, music videos, festivals, concerts, sport</title>'],
  ['<meta name="description" content="BORDZZ, association de production vidéo : aftermovies, clips, captations de festivals, de concerts et de sport, en France et partout en francophonie. Devis gratuit.">',
    '<meta name="description" content="BORDZZ, non-profit video production collective: aftermovies, music videos, festival, concert and sport coverage, in France and across French-speaking countries. Free quote.">'],

  // ---- Données structurées (schema.org)
  ['"slogan": "Tout est prétexte à la Bordzz."', '"slogan": "Everything\'s an excuse for a Bordzz."'],
  [`"description": "Association loi 1901 de production vidéo créée en 2026 : aftermovies, clips musicaux, captations de festivals, de concerts et d'événements sportifs, de la préparation au montage. Basée en France, elle tourne partout en francophonie."`,
    `"description": "French non-profit video production association (loi 1901) founded in 2026: aftermovies, music videos, festival, concert and sports event coverage, from pre-production to the final cut. Based in France, filming across all French-speaking countries."`],
  ['{ "@type": "Country", "name": "Belgique" }', '{ "@type": "Country", "name": "Belgium" }'],
  ['{ "@type": "Country", "name": "Suisse" }', '{ "@type": "Country", "name": "Switzerland" }'],
  ['{ "@type": "AdministrativeArea", "name": "Québec" }', '{ "@type": "AdministrativeArea", "name": "Quebec" }'],
  ['"jobTitle": "Co-fondateur, cadreur" }', '"jobTitle": "Co-founder, camera operator" }'],
  ['"jobTitle": "Co-fondateur, cadreur et monteur" }', '"jobTitle": "Co-founder, camera operator and editor" }', 2],
  ['"jobTitle": "Co-fondateur, photographe" }', '"jobTitle": "Co-founder, photographer" }'],
  ['"knowsAbout": ["Aftermovie", "Clip musical", "Captation de concert", "Vidéo de festival", "Vidéo de sport", "Montage vidéo", "Étalonnage"]',
    '"knowsAbout": ["Aftermovie", "Music video", "Concert filming", "Festival video", "Sports video", "Video editing", "Color grading"]'],
  ['"contactType": "Demande de devis"', '"contactType": "Quote request"'],
  ['"url": "https://bordzz.fr/",\n        "name": "BORDZZ",\n        "inLanguage": "fr"', '"url": "https://bordzz.fr/en",\n        "name": "BORDZZ",\n        "inLanguage": "en"'],
  ['<meta property="og:locale" content="fr_FR">\n  <meta property="og:locale:alternate" content="en_GB">',
    '<meta property="og:locale" content="en_GB">\n  <meta property="og:locale:alternate" content="fr_FR">'],
  ['<meta property="og:url" content="https://bordzz.fr/">', '<meta property="og:url" content="https://bordzz.fr/en">'],
  ['<meta property="og:title" content="BORDZZ — Association de production vidéo">', '<meta property="og:title" content="BORDZZ — Video production collective">'],
  ['<meta name="twitter:title" content="BORDZZ — Association de production vidéo">', '<meta name="twitter:title" content="BORDZZ — Video production collective">'],
  ['content="Une association, pas une agence. Aftermovies, clips, festivals, concerts, sport. Tout est prétexte à la Bordzz."',
    'content="A non-profit, not an agency. Aftermovies, music videos, festivals, concerts, sport. Everything\'s an excuse for a Bordzz."', 2],
  ['content="Logo BORDZZ [PRODUCTION] sur papier gris : Filmmaking // Events clip, based in France"',
    'content="BORDZZ [PRODUCTION] logo on grey paper: Filmmaking // Events clip, based in France"'],
  ['<link rel="canonical" href="https://bordzz.fr/">', '<link rel="canonical" href="https://bordzz.fr/en">'],

  // ---- Intro, en-tête, menu
  ['<a class="skip" href="#main">Aller au contenu</a>', '<a class="skip" href="#main">Skip to content</a>'],
  ['<span>Cliquer pour passer</span>', '<span>Click to skip</span>'],
  ['aria-label="BORDZZ — haut de page"', 'aria-label="BORDZZ — back to top"'],
  ['aria-label="Navigation principale"', 'aria-label="Main navigation"'],
  ['<span data-scramble>Présentation</span>', '<span data-scramble>About</span>'],
  ['<span data-scramble>Équipe</span>', '<span data-scramble>Team</span>'],
  ['<span data-scramble>Projets</span>', '<span data-scramble>Work</span>'],
  [`<nav class="hd__lang" aria-label="Langue">
      <a href="./" hreflang="fr" lang="fr" aria-current="true"><span class="sr-only">Français</span><span aria-hidden="true">FR</span></a>
      <a href="en" hreflang="en" lang="en"><span class="sr-only">English</span><span aria-hidden="true">EN</span></a>
    </nav>`, `<nav class="hd__lang" aria-label="Language">
      <a href="./" hreflang="fr" lang="fr"><span class="sr-only">Français</span><span aria-hidden="true">FR</span></a>
      <a href="en" hreflang="en" lang="en" aria-current="true"><span class="sr-only">English</span><span aria-hidden="true">EN</span></a>
    </nav>`],
  ['aria-label="Navigation mobile"', 'aria-label="Mobile navigation"'],
  ['<i>01</i>Présentation</a>', '<i>01</i>About</a>'],
  ['<i>02</i>Équipe</a>', '<i>02</i>Team</a>'],
  ['<i>03</i>Projets</a>', '<i>03</i>Work</a>'],

  // ---- Accueil
  ['<span class="sr-only">BORDZZ — association de production vidéo</span>', '<span class="sr-only">BORDZZ — non-profit video production collective</span>'],
  ['>Tout est prétexte à la Bordzz.<', '>Everything\'s an excuse for a Bordzz.<', 2],
  ['<strong>Association de production vidéo.</strong> Aftermovies, clips, festivals, concerts, sport&nbsp;: on filme l\'instant, on le monte, il reste.',
    '<strong>Non-profit video production.</strong> Aftermovies, music videos, festivals, concerts, sport: we film the moment, we cut it, it stays.'],
  ['data-cursor="Voir"', 'data-cursor="View"'],
  ['<span class="btn__label">Voir nos projets</span>', '<span class="btn__label">See our work</span>'],
  ['<span class="strip__item">Association</span>', '<span class="strip__item">Collective</span>'],
  ['<span class="strip__item">Clip</span>', '<span class="strip__item">Music video</span>'],

  // ---- 01 Présentation
  ['data-scramble-in>Présentation · association de production vidéo</h2>', 'data-scramble-in>About · non-profit video production</h2>'],
  ['alt="Affiche BORDZZ : le symbole Z noir sur papier froissé, encadré par 20 et 26, mention Founded by Mathys, Alan, Alex, Maël"',
    'alt="BORDZZ poster: the black Z symbol on crumpled paper, framed by 20 and 26, reading Founded by Mathys, Alan, Alex, Maël"'],
  ['Une association, pas une agence. On filme ce qui bouge&nbsp;: un festival, une scène, un terrain, un clip. Chaque événement est un prétexte pour en faire un film qui reste.',
    'A non-profit, not an agency. We film what moves: a festival, a stage, a pitch, a music video. Every event is an excuse to make a film that lasts.'],
  ['<strong>BORDZZ est une association</strong> loi 1901 de production vidéo, créée en 2026 par Mathys, Alan, Alex et Maël. Basés en France, on tourne partout en francophonie&nbsp;: France, Belgique, Suisse, Luxembourg, Québec. Être une asso, c\'est notre façon de faire&nbsp;: un projet collectif, porté par l\'envie de filmer plutôt que par le chiffre. Aftermovies, clips, festivals, concerts, sport, de la prise de vue au montage.',
    '<strong>BORDZZ is a non-profit</strong> video production collective (a French loi 1901 association), founded in 2026 by Mathys, Alan, Alex and Maël. Based in France, we film across the French-speaking world: France, Belgium, Switzerland, Luxembourg, Quebec. Being a non-profit is how we work: a shared project, driven by the urge to film rather than by the numbers. Aftermovies, music videos, festivals, concerts, sport, from shooting to the final cut.'],

  // ---- BORDZZ en bref
  ['aria-labelledby="facts-title">\n            <h3 class="facts__title" id="facts-title">BORDZZ en bref</h3>', 'aria-labelledby="facts-title">\n            <h3 class="facts__title" id="facts-title">BORDZZ at a glance</h3>'],
  ['<dt>Structure</dt><dd>Association loi 1901 de production vidéo (RNA W332037969)</dd>', '<dt>Structure</dt><dd>French non-profit video production association, loi 1901 (RNA W332037969)</dd>'],
  ['<dt>Création</dt><dd>2026, par Mathys, Alan, Alex et Maël</dd>', '<dt>Founded</dt><dd>2026, by Mathys, Alan, Alex and Maël</dd>'],
  ['<dt>Siège</dt><dd>Bordeaux, France</dd>', '<dt>Based in</dt><dd>Bordeaux, France</dd>'],
  ['<dt>Zone</dt><dd>Toute la francophonie&nbsp;: France, Belgique, Suisse, Luxembourg, Québec</dd>', '<dt>Area</dt><dd>All French-speaking countries: France, Belgium, Switzerland, Luxembourg, Quebec</dd>'],
  ['<dt>Spécialités</dt><dd>Aftermovies, clips musicaux, captations de festivals, de concerts et d\'événements sportifs</dd>', '<dt>Specialties</dt><dd>Aftermovies, music videos, festival, concert and sports event coverage</dd>'],
  ['<dt>De A à Z</dt><dd>Préparation, tournage, montage, étalonnage, son, livraison en ligne</dd>', '<dt>End to end</dt><dd>Pre-production, shooting, editing, color grading, sound, online delivery</dd>'],
  ['<dt>Références</dt><dd>Les Ardentes (Liège), Pagaille Festival, The Weeknd à l\'Allianz Riviera (Nice), So La Lune, 63KLUF</dd>', '<dt>Clients</dt><dd>Les Ardentes (Liège), Pagaille Festival, The Weeknd at the Allianz Riviera (Nice), So La Lune, 63KLUF</dd>'],
  ['<dt>Devis</dt><dd>Gratuit, réponse sous 48&nbsp;h&nbsp;:', '<dt>Quote</dt><dd>Free, reply within 48 hours:'],
  ['<span class="service__desc">Le film qui donne envie d\'y retourner.</span>', '<span class="service__desc">The film that makes you want to go back.</span>'],
  ['<span class="service__name">Clip</span><span class="service__desc">Pour les artistes, de l\'idée au dernier plan.</span>',
    '<span class="service__name">Music video</span><span class="service__desc">For artists, from the idea to the last shot.</span>'],
  ['<span class="service__desc">Les scènes, le public, les coulisses.</span>', '<span class="service__desc">The stages, the crowd, the backstage.</span>'],
  ['<span class="service__desc">Le live, au plus près de la scène.</span>', '<span class="service__desc">The live show, as close to the stage as it gets.</span>'],
  ['<span class="service__desc">L\'effort, la vitesse, la tension du match.</span>', '<span class="service__desc">The effort, the speed, the tension of the game.</span>'],

  // ---- 02 Équipe
  ['data-scramble-in>Équipe · vidéastes, cadreurs, monteurs</h2>', 'data-scramble-in>Team · filmmakers, camera operators, editors</h2>'],
  ['Quatre regards,<br>une seule bobine.', 'Four ways of seeing,<br>one single reel.'],
  ['alt="Portrait de Maël"', 'alt="Portrait of Maël"'],
  ['alt="Portrait de Mathys"', 'alt="Portrait of Mathys"'],
  ['alt="Portrait d\'Alex"', 'alt="Portrait of Alex"'],
  ['alt="Portrait d\'Alan"', 'alt="Portrait of Alan"'],
  ['<span class="frame__meta">Co-fondateur · photographe</span>', '<span class="frame__meta">Co-founder · photographer</span>'],
  ['<span class="frame__meta">Co-fondateur · cadreur</span>', '<span class="frame__meta">Co-founder · camera operator</span>'],
  ['<span class="frame__meta">Co-fondateur · cadreur, monteur</span>', '<span class="frame__meta">Co-founder · camera operator, editor</span>', 2],

  // ---- Banderole « On a filmé »
  ['<!-- Banderole : là où on a filmé (à compléter ici à chaque nouvel événement) -->', '<!-- Banner: where we have filmed -->'],
  ['<p class="sr-only">On a filmé&nbsp;: Les Ardentes, Pagaille Festival, Allianz Riviera, So La Lune, 63KLUF.</p>',
    '<p class="sr-only">We have filmed: Les Ardentes, Pagaille Festival, Allianz Riviera, So La Lune, 63KLUF.</p>'],
  ['<span class="strip__label">[On a filmé]</span>', '<span class="strip__label">[We filmed]</span>'],

  // ---- 03 Projets
  ['data-scramble-in>Contact · demande de devis</h2>', 'data-scramble-in>Contact · request a quote</h2>'],
  ['data-scramble-in>Projets · aftermovies, clips, concerts</h2>', 'data-scramble-in>Work · aftermovies, music videos, concerts</h2>'],
  ['aria-label="Filtrer les projets"', 'aria-label="Filter projects"'],
  ['aria-pressed="true">Tous</button>', 'aria-pressed="true">All</button>'],
  ['data-filter="clip" aria-pressed="false">Clip</button>', 'data-filter="clip" aria-pressed="false">Music video</button>'],
  ['aria-label="Affichage"', 'aria-label="View"'],
  ['aria-pressed="true">Liste</button>', 'aria-pressed="true">List</button>'],
  ['aria-pressed="false">Grille</button>', 'aria-pressed="false">Grid</button>'],
  ['<span>N°</span><span>Projet</span><span>Catégorie</span><span>Année</span>', '<span>No.</span><span>Project</span><span>Category</span><span>Year</span>'],

  // ---- 04 Contact
  ['Un événement, un clip, une idée&nbsp;? On en fait un film.', 'An event, a music video, an idea? Let\'s make it a film.'],
  ['Organisateurs, artistes, clubs ou autres assos&nbsp;: écrivez à l\'association, on regarde chaque projet ensemble.',
    'Promoters, artists, clubs or fellow non-profits: write to us in English or French, we look at every project together.'],
  ['data-cursor="Écrire"', 'data-cursor="Write"'],
  ['data-magnetic>Copier l\'adresse</button>', 'data-magnetic>Copy address</button>'],
  ['aria-label="Carte de visite BORDZZ"', 'aria-label="BORDZZ business card"'],

  // ---- Formulaire « Demander un devis »
  ['<h3 class="qform__title" id="qform-title">Demander un devis</h3>', '<h3 class="qform__title" id="qform-title">Request a quote</h3>'],
  ['<p class="qform__note">On répond sous 48&nbsp;h, devis gratuit.</p>', '<p class="qform__note">We reply within 48 hours, free quote.</p>'],
  ['<span>Nom, structure</span>', '<span>Name, organisation</span>'],
  ['<span>Type de projet</span>', '<span>Type of project</span>'],
  ['<option value="clip">Clip</option>', '<option value="clip">Music video</option>'],
  ['<option value="autre">Autre</option>', '<option value="autre">Other</option>'],
  ['<span>Date(s)</span><input type="text" name="date" maxlength="100" placeholder="ex. 12–14 juin 2027">',
    '<span>Date(s)</span><input type="text" name="date" maxlength="100" placeholder="e.g. 12–14 June 2027">'],
  ['<span>Lieu</span><input type="text" name="place" maxlength="150" placeholder="Ville, salle, festival…">',
    '<span>Location</span><input type="text" name="place" maxlength="150" placeholder="City, venue, festival…">'],
  ['<span>Votre projet</span><textarea name="message" rows="4" maxlength="4000" required placeholder="L\'événement, ce que vous imaginez, le budget si vous l\'avez déjà."></textarea>',
    '<span>Your project</span><textarea name="message" rows="4" maxlength="4000" required placeholder="The event, what you have in mind, the budget if you already know it."></textarea>'],
  ['aria-hidden="true">Site web <input', 'aria-hidden="true">Website <input'],
  ['data-cursor="Envoyer"', 'data-cursor="Send"'],
  ['<span class="btn__label">Envoyer la demande</span>', '<span class="btn__label">Send request</span>'],

  // ---- Pied de page, lecteur
  ['<span>© 2026 BORDZZ — Association de production vidéo</span>', '<span>© 2026 BORDZZ — Non-profit video production</span>'],
  ['<a href="#top">Haut de page ↑</a>', '<a href="#top">Back to top ↑</a>'],
  ['data-player-close>Fermer ✕</button>', 'data-player-close>Close ✕</button>'],
  ['aria-label="Vidéos du projet"', 'aria-label="Project videos"'],
  ['aria-label="Vidéo précédente"', 'aria-label="Previous video"'],
  ['aria-label="Vidéo suivante"', 'aria-label="Next video"'],
  ['data-player-share hidden>Lien à ce moment</button>', 'data-player-share hidden>Link to this moment</button>'],
  ['title="J recule · K pause · L avance · , et . image par image · F plein écran · M son">J K L · , . · Échap</span>',
    'title="J back · K pause · L forward · , and . frame by frame · F fullscreen · M sound">J K L · , . · Esc</span>'],
];

const START = '<!-- portfolio:start -->';
const END = '<!-- portfolio:end -->';
const fail = (msg) => { console.error(`\n✗ ${msg}\n`); process.exit(1); };

let html = readFileSync(SRC, 'utf8');

// La liste de index.html doit correspondre à data/portfolio.json (sinon l'une des deux a été retouchée à la main)
const { projects } = JSON.parse(readFileSync(`${root}data/portfolio.json`, 'utf8'));
if (injectProjects(html, projects) !== html) fail('La liste des projets de index.html ne correspond pas à data/portfolio.json.');

for (const [fr, en, n = 1] of T) {
  const count = html.split(fr).length - 1;
  if (count !== n) fail(`Texte introuvable dans index.html (${count} fois au lieu de ${n}) — a-t-il changé ? Ajuster sa ligne dans tools/build-en.mjs :\n  ${fr}`);
  html = html.split(fr).join(en);
}
html = injectProjects(html, projects, 'en');
html = html.replace('<!doctype html>\n', '<!doctype html>\n<!-- FICHIER FABRIQUÉ : ne pas le modifier à la main. Modifier index.html, puis lancer « node tools/build-en.mjs ». -->\n');

// Reste-t-il du français visible ? (texte et attributs lus par les visiteurs, hors code, commentaires et projets)
const visible = html
  .replace(/<!-- portfolio:start -->[\s\S]*?<!-- portfolio:end -->/, ' ') // noms des projets : on ne traduit pas
  .replace(/<script[\s\S]*?<\/script>/g, ' ')
  .replace(/<style[\s\S]*?<\/style>/g, ' ')
  .replace(/<!--[\s\S]*?-->/g, ' ')
  .replace(/<svg[\s\S]*?<\/svg>/g, ' ')
  .replace(/<a [^>]*lang="fr"[^>]*>[\s\S]*?<\/a>/g, ' ');
const said = [
  ...visible.replace(/<[^>]+>/g, '\n').split('\n'),
  ...[...visible.matchAll(/\s(?:alt|aria-label|title|data-cursor|content|placeholder)="([^"]*)"/g)].map((m) => m[1]),
].map((x) => x.trim()).filter(Boolean);
const FRENCH = /[éèêàâçùûôîœ]|&nbsp;[:;?!]|\b(le|la|les|des|du|une|est|et|pour|nos|vous|avec|sur|aux|dans|par)\b/i;
const OK = /^(Maël|Portrait of Maël|BORDZZ poster: .*Maël|BORDZZ is a non-profit.*Maël.*)$/;
// Les noms propres (événements de la banderole) ne se traduisent pas
const NAMES = /Les Ardentes|So La Lune|Liège|Maël/g;
const left = [...new Set(said.filter((x) => FRENCH.test(x.replace(NAMES, '')) && !OK.test(x)))];
if (left.length) fail(`Du français reste dans en.html — ajouter sa traduction dans tools/build-en.mjs :\n  ${left.join('\n  ')}`);

writeFileSync(OUT, html);
console.log(`✓ en.html fabriqué (${T.length} textes traduits, ${projects.length} projets).`);
