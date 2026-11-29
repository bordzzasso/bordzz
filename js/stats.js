/* ==========================================================================
   BORDZZ — statistiques (GoatCounter, sans cookies)
   Le compteur se charge si js/config.js le demande (stats.goatcounter).
   Les évènements du site (« bz:track ») deviennent des évènements GoatCounter :
   brief ouvert / étapes / envoyé, vidéos lancées.
   ========================================================================== */
(() => {
  'use strict';
  const code = window.BZ_CONFIG && window.BZ_CONFIG.stats && window.BZ_CONFIG.stats.goatcounter;
  if (!code) return;

  const s = document.createElement('script');
  s.async = true;
  s.src = 'https://gc.zgo.at/count.js';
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
    if (d.name === 'brief-open') { path = 'brief-ouvert'; title = 'Brief ouvert'; }
    else if (d.name === 'brief-step') { path = `brief-etape-${d.step}`; title = `Brief : étape ${d.step}`; }
    else if (d.name === 'brief-sent') { path = `brief-envoye-${d.type || 'projet'}`; title = `Brief envoyé (${d.type || 'projet'})`; }
    else if (d.name === 'video') { path = `video-${slug(d.title)}`; title = `Vidéo : ${d.title}`; }
    else return;
    send({ path, title, event: true });
  });
})();
