/* ==========================================================================
   BORDZZ — statistiques (GoatCounter, sans cookies)
   Le compteur se charge si js/config.js le demande (stats.goatcounter).
   Les évènements du site (« bz:track ») deviennent des évènements GoatCounter.
   Dans GoatCounter, tapez le nom d'une vidéo dans le filtre pour tout voir d'un coup :
     video-<nom>            vidéo ouverte
     video-<nom>-vu-25/50/75  part réellement regardée (sauter en avant ne compte pas)
     video-<nom>-vu-fin     regardée jusqu'au bout (95 % ou plus)
     partage-<nom>          « Lien à ce moment » copié
     photos-<nom>           visionneuse des photos d'un projet ouverte
     contact-mail / contact-copie / contact-instagram   clics vers l'association
     contact-formulaire                               demande de devis envoyée par le formulaire
     contact-bouton-devis                             clic sur le bouton « Demander un devis » flottant
   Pour ne pas compter vos propres visites : ouvrez une fois bordzz.fr/#toggle-goatcounter
   sur chacun de vos appareils (même lien pour réactiver).
   ========================================================================== */
(() => {
  'use strict';
  const code = window.BZ_CONFIG && window.BZ_CONFIG.stats && window.BZ_CONFIG.stats.goatcounter;
  if (!code) return;

  // Version figée du compteur + empreinte d'intégrité : le navigateur refuse un fichier modifié
  const s = document.createElement('script');
  s.async = true;
  s.integrity = 'sha384-nRw6qfbWyJha9LhsOtSb2YJDyZdKvvCFh0fJYlkquSFjUxp9FVNugbfy8q1jdxI+';
  s.crossOrigin = 'anonymous';
  s.src = 'https://gc.zgo.at/count.v4.js';
  s.dataset.goatcounter = `https://${code}.goatcounter.com/count`;
  document.head.appendChild(s);

  const slug = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const queue = [];
  const send = (ev) => {
    if (window.goatcounter && window.goatcounter.count) window.goatcounter.count(ev);
    else queue.push(ev);
  };
  // Le script arrive après coup : on vide la file dès qu'il est prêt
  s.addEventListener('load', () => { while (queue.length) send(queue.shift()); });

  window.addEventListener('bz:track', (e) => {
    const d = e.detail || {};
    let path = '';
    let title = '';
    if (d.name === 'video') { path = `video-${slug(d.title)}`; title = `Vidéo ouverte : ${d.title}`; }
    else if (d.name === 'watch') {
      path = `video-${slug(d.title)}-vu-${d.step}`;
      title = d.step === 'fin' ? `Vidéo vue jusqu'au bout : ${d.title}` : `Vidéo vue à ${d.step} % : ${d.title}`;
    } else if (d.name === 'share') { path = `partage-${slug(d.title)}`; title = `Lien à un moment copié : ${d.title}`; }
    else if (d.name === 'photo') { path = `photos-${slug(d.title)}`; title = `Photos ouvertes : ${d.title}`; }
    else if (d.name === 'contact') {
      const what = { mail: 'clic sur l\'adresse mail', copie: 'adresse mail copiée', instagram: 'clic vers Instagram', formulaire: 'demande de devis envoyée', 'bouton-devis': 'clic sur le bouton « Demander un devis »' }[d.what];
      if (!what) return;
      path = `contact-${d.what}`;
      title = `Contact : ${what}`;
    } else return;
    send({ path, title, event: true });
  });
})();
