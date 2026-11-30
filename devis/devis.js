/* ==========================================================================
   BORDZZ — Devis et factures : la page du client

   bordzz.fr/devis/?t=<lien secret>            le devis
   bordzz.fr/devis/?t=<lien secret>&f=F-…      une facture (ou un avoir) de ce devis
   bordzz.fr/devis/?apercu                     aperçu de l'équipe (rien n'est envoyé)

   Le client lit son devis, coche les options qui l'intéressent, le télécharge
   en PDF (impression du navigateur) et donne son « Bon pour accord ».
   Le serveur recalcule tout et vérifie tout : voir supabase/schema.sql,
   partie « DEVIS ET FACTURES ». Même calcul des totaux que _quote_totals().
   ========================================================================== */
(() => {
  'use strict';

  // Jamais dans le cadre d'un autre site (sinon on pourrait faire cliquer « Bon pour accord » à l'insu du client)
  if (window.top !== window.self) {
    document.body.replaceChildren(Object.assign(document.createElement('p'), { textContent: 'Pour votre sécurité, ouvrez ce devis directement sur bordzz.fr.' }));
    return;
  }

  const C = window.BZ_CONFIG || {};
  const E = C.espace || {};
  const params = new URLSearchParams(location.search);
  const TOKEN = String(params.get('t') || '').trim().toLowerCase();
  const INV = params.get('f');
  const PREVIEW = params.has('apercu');
  const TRACK = !params.has('equipe');

  const $ = (s, c = document) => c.querySelector(s);

  // Petit constructeur d'éléments (jamais de HTML écrit à partir des données)
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat(3)) {
      if (c === null || c === undefined || c === false || c === '') continue;
      e.append(c && c.nodeType ? c : String(c));
    }
    return e;
  }

  /* ---------- Mise en forme ---------- */
  const EUR = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
  const eur = (x) => EUR.format(Number(x || 0));
  const num = (x) => Number(x || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
  const pct = (x) => `${num(x)} %`;
  const asDate = (s) => (s ? new Date(String(s).length === 10 ? `${s}T12:00:00` : s) : null);
  const dLong = (s) => (s ? asDate(s).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
  const dTime = (s) => (s ? `${dLong(s)} à ${asDate(s).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : '');
  const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const UNITS = {
    forfait: ['forfait', 'forfaits'], jour: ['jour', 'jours'], 'demi-journée': ['demi-journée', 'demi-journées'],
    heure: ['heure', 'heures'], km: ['km', 'km'], pièce: ['pièce', 'pièces'], vidéo: ['vidéo', 'vidéos'],
  };
  const qtyTxt = (q, u) => `${num(q)} ${(UNITS[u] || [u, u])[Number(q) > 1 ? 1 : 0]}`;

  /* ---------- Totaux : le même calcul que la base ---------- */
  const r2 = (x) => (x < 0 ? -1 : 1) * Math.round(Math.abs(x) * 100 + 1e-6) / 100;
  function totals(lines, v) {
    let sub = 0;
    let opt = 0;
    for (const l of lines) {
      if (l.kind === 'section') continue;
      const line = r2(Number(l.qty) * Number(l.unit_price));
      if (l.optional && !l.included) { opt += line; continue; }
      sub += line;
    }
    sub = r2(sub);
    const discount = r2((sub * Number(v.discount_pct || 0)) / 100);
    const net = r2(sub - discount);
    const vat = v.vat_mode === 'assujetti' ? r2((net * Number(v.vat_rate || 0)) / 100) : 0;
    const total = r2(net + vat);
    return { subtotal: sub, discount, net, vat, total, deposit: r2((total * Number(v.deposit_pct || 0)) / 100), options_left: r2(opt) };
  }

  /* ---------- Serveur ---------- */
  async function rpc(fn, body) {
    let res;
    try {
      res = await fetch(`${E.supabaseUrl}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: { apikey: E.supabaseKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch (e) {
      throw new Error('Pas de connexion au serveur. Vérifiez votre réseau et réessayez.');
    }
    let data = null;
    try { data = await res.json(); } catch (e) { /* réponse vide */ }
    if (!res.ok) {
      const m = (data && data.message) || '';
      if (/could not find the function|schema cache/i.test(m)) throw new Error('Le service des devis est en cours de mise à jour. Réessayez dans quelques minutes.');
      throw new Error(m || `Erreur ${res.status}. Réessayez dans un instant.`);
    }
    return data;
  }

  /* ---------- Messages ---------- */
  const toastEl = $('[data-toast]');
  let toastTimer = 0;
  function toast(msg, ok = false) {
    toastEl.textContent = msg;
    toastEl.classList.toggle('is-ok', ok);
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, ok ? 4200 : 6000);
  }

  const desk = $('[data-desk]');
  const dock = $('[data-dock]');
  const printBtn = $('[data-print]');
  const contact = $('[data-contact]');
  const barState = $('[data-bar-state]');

  function fail(title, text) {
    dock.hidden = true;
    printBtn.disabled = true;
    desk.replaceChildren(h('div', { class: 'fail' },
      h('h1', { text: title }),
      h('p', { text }),
      h('p', {}, 'Une question ? ', h('a', { href: `mailto:${C.email || 'bordzz.asso@gmail.com'}`, text: C.email || 'bordzz.asso@gmail.com' }))));
  }

  printBtn.addEventListener('click', () => window.print());

  /* ======================================================================
     MORCEAUX COMMUNS DU DOCUMENT
     ====================================================================== */
  const crops = () => ['tl', 'tr', 'bl', 'br'].map((c) => h('span', { class: `crop crop--${c}`, 'aria-hidden': 'true' }));

  function orgBlock(org) {
    return h('div', { class: 'doc__brand' },
      h('span', { class: 'mark', role: 'img', 'aria-label': org.name || 'BORDZZ.' }),
      h('p', { class: 'doc__org' },
        h('b', { text: org.name }), h('br'),
        org.legal_form, h('br'),
        org.address, h('br'),
        [org.email, org.phone, org.website].filter(Boolean).join(' · ')));
  }

  function clientBlock(c, title = 'Pour') {
    const lines = [c.name && c.org ? c.name : '', c.address, c.siren ? `SIREN ${c.siren}` : ''].filter(Boolean).join('\n');
    return h('div', {},
      h('h2', { class: 'doc__h', text: title }),
      h('p', {}, h('span', { class: 'big', text: c.org || c.name || '—' }), lines));
  }

  function projectBlock(v) {
    const when = [v.event_date ? dLong(v.event_date) : '', v.event_place].filter(Boolean).join(' · ');
    return h('div', {},
      h('h2', { class: 'doc__h', text: 'Projet' }),
      h('p', {}, h('span', { class: 'big', text: v.title || 'Production vidéo' }), when));
  }

  // Les lignes du devis. sel = options choisies (indices) ; editable = cases à cocher actives.
  // Un titre de partie (« Tournage »…) montre le sous-total de ses lignes ; une partie vide n'est pas montrée.
  function linesTable(lines, v, { sel = null, editable = false, onToggle = null } = {}) {
    const ht = v.vat_mode === 'assujetti' ? ' HT' : '';
    const body = h('tbody');
    const filled = new Set();
    let sec = null;
    lines.forEach((l, i) => { if (l.kind === 'section') sec = i; else if (sec !== null) filled.add(sec); });
    lines.forEach((l, i) => {
      if (l.kind === 'section') {
        if (filled.has(i)) body.append(h('tr', { class: 'sec', 'data-sec': i }, h('td', { colspan: '3' }, h('span', { class: 'sec__label', text: l.label })), h('td', { class: 'sec__sum' })));
        return;
      }
      const on = !l.optional || (sel ? sel.has(i) : !!l.included);
      const amount = r2(Number(l.qty) * Number(l.unit_price));
      let label;
      if (l.optional && (editable || sel)) {
        const box = h('input', { type: 'checkbox', 'data-i': i, checked: on, disabled: !editable, 'aria-label': `Option : ${l.label}` });
        if (onToggle) box.addEventListener('change', () => onToggle(i, box.checked));
        label = h('label', { class: 'opt' }, box, h('span', {},
          h('span', { class: 'line__label', text: l.label }), h('span', { class: 'tag', text: 'Option' }),
          l.description ? h('span', { class: 'line__desc', text: l.description }) : null,
          !on ? h('span', { class: 'off-note', text: editable ? 'Non retenue : cochez pour l\'ajouter' : 'Option non retenue' }) : null));
      } else {
        label = h('span', {}, h('span', { class: 'line__label', text: l.label }),
          l.description ? h('span', { class: 'line__desc', text: l.description }) : null);
      }
      body.append(h('tr', { class: on ? '' : 'is-off' },
        h('td', {}, label),
        h('td', { class: 'qty', 'data-pu': eur(l.unit_price) }, qtyTxt(l.qty, l.unit)),
        h('td', { class: 'pu' }, eur(l.unit_price)),
        h('td', { class: 'amount' }, eur(amount))));
    });
    const table = h('table', { class: 'lines' },
      h('thead', {}, h('tr', {}, h('th', { text: 'Désignation' }), h('th', { text: 'Quantité' }), h('th', { text: `Prix unitaire${ht}` }), h('th', { text: `Total${ht}` }))),
      body);
    paintSections(table, lines, sel);
    return table;
  }

  // Sous-totaux des parties (mis à jour quand le client coche une option)
  function paintSections(root, lines, sel) {
    let sec = null;
    let sum = 0;
    const flush = () => {
      if (sec === null) return;
      const c = root.querySelector(`tr[data-sec="${sec}"] .sec__sum`);
      if (c) c.textContent = eur(sum);
    };
    lines.forEach((l, i) => {
      if (l.kind === 'section') { flush(); sec = i; sum = 0; return; }
      if (!l.optional || (sel ? sel.has(i) : !!l.included)) sum += r2(Number(l.qty) * Number(l.unit_price));
    });
    flush();
  }

  // « Une modification à demander ? » : le client écrit à l'équipe depuis le devis
  function requestBox(v) {
    const mine = v.requests || [];
    const text = h('textarea', { maxlength: '2000', rows: '4', disabled: PREVIEW, placeholder: 'Par exemple : retirer le drone, ajouter une version verticale, décaler la date…' });
    const btn = h('button', { class: 'btn btn--ink', type: 'submit', disabled: PREVIEW }, 'Envoyer ma demande');
    const list = h('ol', { class: 'asks' });
    const drawList = () => list.replaceChildren(...mine.map((m) => h('li', {}, h('span', { text: `Votre demande du ${dTime(m.at)}` }), h('p', { text: m.text }))));
    drawList();
    const form = h('form', {}, h('label', { class: 'field' }, h('span', { text: 'Ce que vous aimeriez changer' }), text), btn);
    const box = h('details', { class: 'refuse ask no-print', open: mine.length ? true : null },
      h('summary', { text: 'Une modification à demander ?' }),
      h('p', { class: 'accept__fine', text: 'L\'équipe reçoit votre message, vous répond et vous renvoie le devis modifié au même lien.' }),
      list, form);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (PREVIEW) return;
      const t = text.value.trim();
      if (t.length < 3) { toast('Écrivez votre demande.'); text.focus(); return; }
      btn.disabled = true;
      try {
        await rpc('quote_message', { p_token: TOKEN, p_text: t });
        mine.push({ at: new Date().toISOString(), text: t });
        v.requests = mine;
        text.value = '';
        drawList();
        toast('Demande envoyée : l\'équipe BORDZZ vous répond très vite.', true);
      } catch (e) {
        toast(e.message);
      } finally {
        btn.disabled = false;
      }
    });
    return box;
  }

  // Le bloc des totaux
  function sumTable(t, v, { deposit = true, extra = [] } = {}) {
    const rows = [];
    const ttc = v.vat_mode === 'assujetti';
    if (Number(t.discount) > 0) {
      rows.push(['Sous-total', eur(t.subtotal)]);
      rows.push([`Remise ${pct(v.discount_pct)}${v.discount_label ? ` · ${v.discount_label}` : ''}`, `−${eur(t.discount).replace('-', '')}`]);
    }
    if (ttc) {
      rows.push(['Total HT', eur(t.net)]);
      rows.push([`TVA ${pct(v.vat_rate)}`, eur(t.vat)]);
      rows.push(['Total TTC', eur(t.total), 'is-total']);
    } else {
      rows.push(['Total', eur(t.total), 'is-total']);
    }
    if (deposit && Number(v.deposit_pct) > 0 && Number(t.deposit) > 0) {
      rows.push([`Acompte à la commande (${pct(v.deposit_pct)})`, eur(t.deposit), 'is-soft']);
      rows.push(['Solde à la livraison', eur(r2(t.total - t.deposit)), 'is-soft']);
    }
    rows.push(...extra);
    return h('table', {}, h('tbody', {}, rows.map(([a, b, c]) => h('tr', { class: c || '' }, h('td', { text: a }), h('td', { text: b })))));
  }

  function vatMention(org, v) {
    if (v.vat_mode === 'assujetti') return org.vat_number ? `N° de TVA intracommunautaire : ${org.vat_number}` : '';
    return org.vat_mention || 'TVA non applicable, art. 293 B du CGI';
  }

  // Pénalités de retard : mentions obligatoires entre professionnels (Code de commerce, L441-10 et D441-5)
  function lateTerms(isPro) {
    return isPro
      ? 'En cas de retard de paiement : pénalités au taux appliqué par la Banque centrale européenne à son opération de refinancement la plus récente, majoré de 10 points, et indemnité forfaitaire pour frais de recouvrement de 40 € (art. L441-10 et D441-5 du Code de commerce). Pas d\'escompte pour paiement anticipé.'
      : 'En cas de retard de paiement, des pénalités au taux de l\'intérêt légal pourront être appliquées. Pas d\'escompte pour paiement anticipé.';
  }

  function payBlock(org, ref) {
    if (!org.iban) return 'Par virement (coordonnées bancaires sur la facture).';
    return h('span', {}, 'Par virement · IBAN ', h('span', { class: 'iban', text: org.iban }), org.bic ? ` · BIC ${org.bic}` : '', ref ? ` · référence ${ref}` : '');
  }

  function footer(org) {
    return h('footer', { class: 'doc__foot' },
      [org.name, org.legal_form, org.address, org.siret ? `SIRET ${org.siret}` : '', org.rna ? `RNA ${org.rna}` : '', org.ape ? `APE ${org.ape}` : '']
        .filter(Boolean).join(' · '));
  }

  /* ======================================================================
     LE DEVIS
     ====================================================================== */
  const STATUS = {
    sent: 'En attente de votre accord', viewed: 'En attente de votre accord', accepted: 'Accepté', invoiced: 'Accepté · facturé',
    paid: 'Accepté · réglé', refused: 'Refusé', expired: 'Expiré', draft: 'Brouillon',
  };

  function renderQuote(v) {
    const org = v.org || {};
    const open = ['sent', 'viewed', 'draft'].includes(v.status) && (PREVIEW || v.status !== 'draft');
    const sel = new Set(v.lines.map((l, i) => (l.optional && l.included ? i : -1)).filter((i) => i >= 0));
    const curLines = () => v.lines.map((l, i) => ({ ...l, included: !l.optional || sel.has(i) }));
    let t = open ? totals(curLines(), v) : v.totals;

    document.title = `Devis ${v.number} · ${org.name || 'BORDZZ.'}`;
    barState.replaceChildren(`Devis ${v.number} · `, h('b', { text: STATUS[v.status] || '' }));
    contact.hidden = !org.email;
    contact.href = `mailto:${org.email}?subject=${encodeURIComponent(`Devis ${v.number}`)}`;

    const sumBox = h('div');
    const recap = h('p', { class: 'accept__recap' });
    const dockTotal = $('[data-dock-total]');
    const goBtn = h('button', { class: 'btn btn--rec accept__go', type: 'submit' }, 'Bon pour accord');
    const hasOptions = v.lines.some((l) => l.optional);

    function refresh() {
      t = open ? totals(curLines(), v) : v.totals;
      sumBox.replaceChildren(sumTable(t, v));
      const chosen = v.lines.filter((l, i) => l.optional && sel.has(i)).map((l) => l.label);
      const ttc = v.vat_mode === 'assujetti' ? ' TTC' : '';
      recap.replaceChildren(
        'Montant total : ', h('b', { text: `${eur(t.total)}${ttc}` }),
        Number(t.deposit) > 0 ? ` · acompte de ${eur(t.deposit)} à la commande` : '', h('br'),
        hasOptions ? `Options retenues : ${chosen.length ? chosen.join(', ') : 'aucune'}` : '');
      goBtn.textContent = `Bon pour accord · ${eur(t.total)}`;
      dockTotal.textContent = eur(t.total);
      paintSections(desk, v.lines, sel);
    }

    function toggle(i, on) {
      if (on) sel.add(i); else sel.delete(i);
      const tr = desk.querySelector(`input[data-i="${i}"]`).closest('tr');
      tr.classList.toggle('is-off', !on);
      const note = tr.querySelector('.off-note');
      if (!on && !note) tr.querySelector('.opt > span').append(h('span', { class: 'off-note', text: 'Non retenue : cochez pour l\'ajouter' }));
      if (on && note) note.remove();
      refresh();
    }

    // En-tête
    const meta = [['Date', dLong(v.date)]];
    if (open || v.status === 'expired') meta.push(['Valable jusqu\'au', dLong(v.valid_until)]);
    if (v.revision > 0) meta.push(['Révision', String(v.revision)]);
    const head = h('header', { class: 'doc__head' }, orgBlock(org),
      h('div', { class: 'doc__kind' }, h('p', { class: 'kicker', text: 'Devis' }), h('h1', { text: v.number }),
        h('dl', { class: 'doc__meta' }, meta.map(([a, b]) => [h('dt', { text: a }), h('dd', { text: b })]))));

    // Conditions
    const terms = h('section', { class: 'terms', 'aria-label': 'Conditions' },
      h('p', { class: 'terms__item' }, h('b', { text: 'Retours compris' }),
        `${v.rounds_allowed} tour${v.rounds_allowed > 1 ? 's' : ''} de retours, dans l'espace client BORDZZ : vous commentez chaque version du montage directement sur la vidéo.`),
      h('p', { class: 'terms__item' }, h('b', { text: 'Paiement' }),
        Number(v.deposit_pct) > 0 ? `Acompte de ${pct(v.deposit_pct)} à la commande, solde à la livraison. ` : 'À la livraison. ',
        `Factures payables à ${org.payment_days || 30} jours au plus.`),
      h('p', { class: 'terms__item' }, h('b', { text: 'Règlement' }), payBlock(org)),
      h('p', { class: 'terms__item' }, h('b', { text: 'Validité' }), `Ce devis est valable jusqu'au ${dLong(v.valid_until)}.`),
      v.notes ? h('p', { class: 'terms__item terms__wide' }, h('b', { text: 'Remarques' }), v.notes) : null,
      org.terms ? h('p', { class: 'terms__item terms__wide' }, h('b', { text: 'Conditions générales' }), org.terms) : null,
      h('p', { class: 'terms__item terms__wide' }, h('b', { text: 'Retard de paiement' }), lateTerms(v.client && v.client.is_pro !== false)));

    // Accord, refus, ou tampon
    let accept;
    if (['accepted', 'invoiced', 'paid'].includes(v.status)) {
      accept = h('div', { class: 'stamp', id: 'accord' },
        h('span', { class: 'stamp__h', text: 'Bon pour accord' }),
        h('span', { class: 'stamp__t', text: `${v.accepted_name} · le ${dTime(v.accepted_at)}` }),
        h('span', { class: 'stamp__t', text: `Montant accepté : ${eur(v.totals.total)}${v.vat_mode === 'assujetti' ? ' TTC' : ''}` }));
    } else if (v.status === 'refused') {
      accept = h('p', { class: 'banner', id: 'accord' }, h('b', { text: 'Devis refusé' }), ` le ${dLong(v.refused_at)}. Un autre projet ? Écrivez-nous, avec plaisir.`);
    } else if (v.status === 'expired') {
      accept = h('div', { id: 'accord' },
        h('p', { class: 'banner' }, h('b', { text: 'Ce devis a expiré' }), ` le ${dLong(v.valid_until)}. Écrivez-nous à ${org.email}, ou ci-dessous : nous le prolongeons volontiers.`),
        requestBox(v));
    } else {
      const name = h('input', { type: 'text', name: 'name', autocomplete: 'name', maxlength: '120', required: true, disabled: PREVIEW });
      const ok = h('input', { type: 'checkbox', required: true, disabled: PREVIEW });
      const who = v.client && v.client.org ? ` et je suis habilité·e à engager ${v.client.org}` : '';
      const form = h('form', { class: 'no-print', novalidate: true },
        recap,
        h('label', { class: 'field' }, h('span', { text: 'Votre prénom et votre nom' }), name),
        h('label', { class: 'check' }, ok, h('span', { text: `J'ai lu ce devis et ses conditions, je les accepte${who}.` })),
        goBtn,
        h('p', { class: 'accept__fine', text: 'Votre accord vaut signature : nous enregistrons votre nom, la date, l\'heure et l\'adresse de connexion, et vous recevez une confirmation par mail. Vous pouvez aussi imprimer ce devis, le signer et nous le renvoyer.' }));
      if (PREVIEW) goBtn.disabled = true;
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        if (PREVIEW) return;
        if (name.value.trim().length < 3) { toast('Écrivez votre prénom et votre nom.'); name.focus(); return; }
        if (!ok.checked) { toast('Cochez la case pour confirmer que vous acceptez le devis.'); return; }
        goBtn.disabled = true;
        try {
          const nv = await rpc('quote_accept', { p_token: TOKEN, p_name: name.value.trim(), p_options: [...sel] });
          render(nv);
          toast('Merci ! Votre accord est enregistré : une confirmation part dans votre boîte mail.', true);
          const st = $('#accord');
          if (st) st.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (e) {
          toast(e.message);
          goBtn.disabled = false;
        }
      });

      const reason = h('textarea', { maxlength: '1000', rows: '3', disabled: PREVIEW });
      const refuseBtn = h('button', { class: 'btn btn--ink', type: 'submit', disabled: PREVIEW }, 'Refuser le devis');
      const refuse = h('details', { class: 'refuse no-print' }, h('summary', { text: 'Ce devis ne vous convient pas ?' }),
        h('form', {},
          h('label', { class: 'field' }, h('span', { text: 'Pourquoi ? (facultatif, ça nous aide)' }), reason),
          refuseBtn));
      refuse.querySelector('form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        if (PREVIEW) return;
        if (!window.confirm('Refuser ce devis ? L\'équipe BORDZZ sera prévenue.')) return;
        refuseBtn.disabled = true;
        try {
          render(await rpc('quote_refuse', { p_token: TOKEN, p_reason: reason.value.trim() }));
          toast('C\'est noté. Merci d\'avoir pris le temps de nous répondre.', true);
        } catch (e) {
          toast(e.message);
          refuseBtn.disabled = false;
        }
      });

      accept = h('section', { class: 'accept', id: 'accord', 'aria-labelledby': 'accord-h' },
        h('h2', { class: 'accept__h', id: 'accord-h', text: 'Bon pour accord' }),
        h('p', { class: 'accept__lead no-print', text: hasOptions ? 'Cochez les options qui vous intéressent dans le tableau : le total se met à jour. Puis donnez votre accord ici.' : 'Tout vous convient ? Donnez votre accord ici, en une minute.' }),
        form, requestBox(v), refuse,
        // Sur papier : la case à signer
        h('div', { class: 'sign print-only' },
          h('div', { class: 'sign__box', text: 'Date, nom et qualité du signataire' }),
          h('div', { class: 'sign__box', text: 'Signature, précédée de la mention « Bon pour accord »' })));
    }

    const sheet = h('article', { class: 'sheet', 'aria-label': `Devis ${v.number}` },
      crops(), head,
      h('section', { class: 'doc__parties' }, clientBlock(v.client || {}), projectBlock(v)),
      v.intro ? h('p', { class: 'doc__intro', text: v.intro }) : null,
      linesTable(v.lines, v, { sel, editable: open, onToggle: toggle }),
      h('div', { class: 'sum' }, h('p', { class: 'sum__note' },
        vatMention(org, v),
        open && Number(t.options_left) > 0 ? h('span', {}, h('br'), 'Les options non cochées ne sont pas comptées.') : null), sumBox),
      terms, accept, footer(org));

    desk.replaceChildren(sheet, docsList(v));
    refresh();
    printBtn.disabled = false;

    // Barre du bas : le total, et un raccourci vers l'accord (cachée quand l'accord est à l'écran)
    dock.hidden = !open;
    $('[data-dock-go]').hidden = PREVIEW;
    if (open && 'IntersectionObserver' in window) {
      const io = new IntersectionObserver((es) => es.forEach((e) => dock.classList.toggle('is-away', e.isIntersecting)), { threshold: 0.15 });
      io.observe(accept);
    }
  }

  // Les factures liées au devis, sous la feuille
  const KIND = { acompte: 'Facture d\'acompte', solde: 'Facture de solde', totale: 'Facture', avoir: 'Avoir' };
  function invStatus(inv) {
    if (inv.kind === 'avoir') return { text: `Annule ${inv.snapshot.refers_to_number || 'une facture'}`, due: false };
    if (inv.cancelled_at) return { text: 'Annulée par un avoir', due: false };
    if (inv.paid_at) return { text: `Réglée le ${dLong(inv.paid_at)}`, due: false };
    const late = inv.due && inv.due < todayISO();
    return { text: inv.due && inv.due > todayISO() ? `À régler avant le ${dLong(inv.due)}` : late ? `Échue le ${dLong(inv.due)}` : 'À régler dès réception', due: true };
  }
  function docsList(v) {
    if (!v.invoices || !v.invoices.length) return '';
    return h('aside', { class: 'docs', 'aria-label': 'Vos factures' },
      h('h2', { text: 'Vos factures' }),
      h('ol', {}, v.invoices.map((inv) => {
        const s = invStatus(inv);
        return h('li', {}, h('a', { href: `?t=${TOKEN}&f=${encodeURIComponent(inv.number)}${TRACK ? '' : '&equipe'}` },
          h('span', {}, h('span', { class: 'docs__n', text: `${KIND[inv.kind]} ${inv.number}` }), ` · ${dLong(inv.issued_at)}`),
          h('span', { class: `docs__s${s.due ? ' is-due' : ''}`, text: s.text }),
          h('span', { text: eur(inv.total) })));
      })));
  }

  /* ======================================================================
     UNE FACTURE (OU UN AVOIR)
     ====================================================================== */
  function renderInvoice(v, inv) {
    const s = inv.snapshot || {};
    const org = s.org || v.org || {};
    const client = s.client || v.client || {};
    const kind = KIND[inv.kind] || 'Facture';
    const ttc = s.vat_mode === 'assujetti';
    document.title = `${kind} ${inv.number} · ${org.name || 'BORDZZ.'}`;
    barState.replaceChildren(`${kind} ${inv.number} · `, h('b', { text: invStatus(inv).text }));
    contact.hidden = !org.email;
    contact.href = `mailto:${org.email}?subject=${encodeURIComponent(`${kind} ${inv.number}`)}`;
    dock.hidden = true;

    const meta = [['Date', dLong(inv.issued_at)]];
    if (inv.kind !== 'avoir') meta.push(['Échéance', inv.due && inv.due > String(inv.issued_at).slice(0, 10) ? dLong(inv.due) : 'À réception']);
    meta.push(['Devis', s.quote_number || v.number]);
    if (inv.kind === 'avoir') meta.push(['Annule', s.refers_to_number || '']);

    let body;
    const ht = ttc ? ' HT' : '';
    if (inv.kind === 'acompte' || inv.kind === 'avoir') {
      const label = inv.kind === 'acompte'
        ? `Acompte de ${pct(s.deposit_pct)} à la commande · devis ${s.quote_number} accepté le ${dLong(s.accepted_at)}`
        : `Annulation de la ${KIND[s.refers_to_kind] ? KIND[s.refers_to_kind].toLowerCase() : 'facture'} ${s.refers_to_number} du ${dLong(s.refers_to_date)}`;
      const desc = inv.kind === 'acompte'
        ? `${s.title || 'Production vidéo'} · montant total du devis : ${eur(s.totals && s.totals.total)}${ttc ? ' TTC' : ''}`
        : `Motif : ${s.reason || '—'}`;
      body = [
        h('table', { class: 'lines' },
          h('thead', {}, h('tr', {}, h('th', { text: 'Désignation' }), h('th', { text: 'Quantité' }), h('th', { text: `Prix unitaire${ht}` }), h('th', { text: `Total${ht}` }))),
          h('tbody', {}, h('tr', {},
            h('td', {}, h('span', { class: 'line__label', text: label }), h('span', { class: 'line__desc', text: desc })),
            h('td', { class: 'qty', 'data-pu': eur(inv.net) }, '1'),
            h('td', { class: 'pu' }, eur(inv.net)),
            h('td', { class: 'amount' }, eur(inv.net))))),
        h('div', { class: 'sum' }, h('p', { class: 'sum__note', text: vatMention(org, s) }),
          h('table', {}, h('tbody', {},
            ttc ? [h('tr', {}, h('td', { text: 'Total HT' }), h('td', { text: eur(inv.net) })),
              h('tr', {}, h('td', { text: `TVA ${pct(s.vat_rate)}` }), h('td', { text: eur(inv.vat) }))] : null,
            h('tr', { class: 'is-total' }, h('td', { text: inv.kind === 'avoir' ? 'Montant de l\'avoir' : ttc ? 'Total TTC' : 'Total' }), h('td', { text: eur(inv.total) }))))),
      ];
    } else {
      const extra = [];
      if (inv.kind === 'solde') {
        (s.deposits || []).forEach((d) => extra.push([`Acompte facturé (${d.number} du ${dLong(d.issued_at)})`, `−${eur(d.total).replace('-', '')}`]));
        extra.push(['Reste à payer', eur(inv.total), 'is-due']);
      }
      body = [
        linesTable(s.lines || [], s),
        h('div', { class: 'sum' }, h('p', { class: 'sum__note', text: vatMention(org, s) }), sumTable(s.totals || {}, s, { deposit: false, extra })),
      ];
    }

    let state = null;
    if (inv.cancelled_at) state = h('p', { class: 'banner' }, h('b', { text: 'Facture annulée' }), ` par un avoir le ${dLong(inv.cancelled_at)}. Rien à régler pour cette facture.`);
    else if (inv.paid_at) state = h('div', { class: 'stamp stamp--ok' }, h('span', { class: 'stamp__h', text: 'Réglée' }), h('span', { class: 'stamp__t', text: `le ${dLong(inv.paid_at)}. Merci !` }));

    const terms = h('section', { class: 'terms', 'aria-label': 'Conditions' },
      inv.kind !== 'avoir' && !inv.paid_at && !inv.cancelled_at ? h('p', { class: 'terms__item terms__wide' }, h('b', { text: 'Règlement' }),
        inv.due && inv.due > String(inv.issued_at).slice(0, 10) ? `Avant le ${dLong(inv.due)}. ` : 'Dès réception. ', payBlock(org, inv.number)) : null,
      inv.kind === 'avoir' && s.was_paid ? h('p', { class: 'terms__item terms__wide' }, h('b', { text: 'Remboursement' }), 'La facture annulée avait été réglée : le montant de cet avoir vous est remboursé ou déduit d\'une prochaine facture.') : null,
      h('p', { class: 'terms__item' }, h('b', { text: 'Nature' }), 'Prestation de services (production vidéo).'),
      s.event_date || s.event_place ? h('p', { class: 'terms__item' }, h('b', { text: 'Date de la prestation' }), [s.event_date ? dLong(s.event_date) : '', s.event_place].filter(Boolean).join(' · ')) : null,
      inv.kind !== 'avoir' ? h('p', { class: 'terms__item terms__wide' }, h('b', { text: 'Retard de paiement' }), lateTerms(client.is_pro !== false)) : null);

    const sheet = h('article', { class: 'sheet', 'aria-label': `${kind} ${inv.number}` },
      crops(),
      h('header', { class: 'doc__head' }, orgBlock(org),
        h('div', { class: 'doc__kind' }, h('p', { class: 'kicker', text: kind }), h('h1', { text: inv.number }),
          h('dl', { class: 'doc__meta' }, meta.map(([a, b]) => [h('dt', { text: a }), h('dd', { text: b })])))),
      h('section', { class: 'doc__parties' }, clientBlock(client, 'Facturé à'), projectBlock(s)),
      body, state, terms, footer(org));

    const back = h('a', { class: 'docs__back', href: `?t=${TOKEN}${TRACK ? '' : '&equipe'}` }, `← Retour au devis ${s.quote_number || v.number}`);
    desk.replaceChildren(h('div', { class: 'docs no-print' }, back), sheet, docsList(v));
    printBtn.disabled = false;
  }

  /* ======================================================================
     DÉMARRAGE
     ====================================================================== */
  function render(v) {
    if (INV) {
      const inv = (v.invoices || []).find((i) => i.number === INV);
      if (!inv) { fail('Facture introuvable', 'Cette facture n\'existe pas, ou pas pour ce devis. Vérifiez le lien reçu par mail.'); return; }
      renderInvoice(v, inv);
    } else {
      renderQuote(v);
    }
  }

  async function boot() {
    if (PREVIEW) {
      $('[data-preview]').hidden = false;
      let v = null;
      try { v = JSON.parse(localStorage.getItem('bz-devis-apercu') || 'null'); } catch (e) { v = null; }
      if (!v || !v.number) { fail('Pas d\'aperçu', 'Ouvrez l\'aperçu depuis la fiche du devis, dans l\'espace équipe.'); return; }
      renderQuote(v);
      // L'aperçu suit la fiche en direct : chaque changement de l'équipe arrive par le stockage du navigateur
      window.addEventListener('storage', (e) => {
        if (e.key !== 'bz-devis-apercu' || !e.newValue) return;
        try {
          const nv = JSON.parse(e.newValue);
          const y = window.scrollY;
          renderQuote(nv);
          window.scrollTo(0, y);
        } catch (err) { /* aperçu illisible : on garde l'ancien */ }
      });
      return;
    }
    if (!/^[0-9a-f]{48}$/.test(TOKEN)) {
      fail('Lien incomplet', 'Ce lien de devis n\'est pas complet. Ouvrez-le directement depuis le mail reçu, ou demandez-le à l\'équipe BORDZZ.');
      return;
    }
    if (!E.supabaseUrl || !E.supabaseKey) { fail('Service indisponible', 'Réessayez dans quelques minutes.'); return; }
    try {
      render(await rpc('quote_public', { p_token: TOKEN, p_track: TRACK }));
    } catch (e) {
      fail('Devis indisponible', e.message);
    }
  }

  boot();
})();
