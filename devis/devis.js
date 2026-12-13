/* ==========================================================================
   BORDZZ — Devis et factures : la page du client

   bordzz.fr/devis/?t=<lien secret>            le devis
   bordzz.fr/devis/?t=<lien secret>&f=F-…      une facture (ou un avoir) de ce devis
   bordzz.fr/devis/?apercu                     aperçu de l'équipe (rien n'est envoyé)

   Le client lit son devis, coche les options qui l'intéressent, le télécharge
   en PDF (impression du navigateur) et donne son « Bon pour accord ».
   La mise en page suit les devis de BORDZZ : destinataire, référence,
   événement et livrables en haut ; un tableau par parties avec remises
   (100 % = offert) et sous-totaux ; en bas, ce qui est offert, la valeur
   totale et le net à payer, les conditions et les signatures.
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
  const put = (el, ...kids) => el.replaceChildren(...kids.flat(3).filter((k) => k !== null && k !== undefined && k !== false && k !== ''));

  /* ---------- Mise en forme ---------- */
  const EUR = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
  const eur = (x) => EUR.format(Number(x || 0));
  const minus = (x) => `−${EUR.format(Math.abs(Number(x || 0)))}`;
  const num = (x) => Number(x || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
  const pct = (x) => `${num(x)} %`;
  const asDate = (s) => (s ? new Date(String(s).length === 10 ? `${s}T12:00:00` : s) : null);
  const dLong = (s) => (s ? asDate(s).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
  const dShort = (s) => (s ? asDate(s).toLocaleDateString('fr-FR') : '');
  const dTime = (s) => (s ? `${dLong(s)} à ${asDate(s).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : '');
  const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const lower1 = (s) => String(s || '').replace(/^./, (c) => c.toLowerCase());
  // « 11 – 12 septembre 2027 », « 30 août – 2 septembre 2027 », ou une seule date
  function dateRange(a, b) {
    if (!a) return '';
    if (!b || b === a) return dLong(a);
    const x = asDate(a);
    const y = asDate(b);
    const month = (d) => d.toLocaleDateString('fr-FR', { month: 'long' });
    if (x.getFullYear() !== y.getFullYear()) return `${dLong(a)} – ${dLong(b)}`;
    if (x.getMonth() !== y.getMonth()) return `${x.getDate()} ${month(x)} – ${y.getDate()} ${month(y)} ${y.getFullYear()}`;
    return `${x.getDate()} – ${y.getDate()} ${month(y)} ${y.getFullYear()}`;
  }

  /* ---------- Totaux : le même calcul que la base ---------- */
  const r2 = (x) => (x < 0 ? -1 : 1) * Math.round(Math.abs(x) * 100 + 1e-6) / 100;
  const isItem = (l) => l && l.kind !== 'section' && l.kind !== 'note';
  // Une ligne : son prix, puis sa remise (100 % = offert)
  const lineGross = (l) => r2(Number(l.qty) * Number(l.unit_price));
  const lineNet = (l) => r2(lineGross(l) * (1 - Number(l.discount || 0) / 100));
  function totals(lines, v) {
    let gross = 0;
    let sub = 0;
    let opt = 0;
    for (const l of lines) {
      if (!isItem(l)) continue;
      if (l.optional && !l.included) { opt += lineNet(l); continue; }
      gross += lineGross(l);
      sub += lineNet(l);
    }
    gross = r2(gross);
    sub = r2(sub);
    const discount = r2((sub * Number(v.discount_pct || 0)) / 100);
    const net = r2(sub - discount);
    const vat = v.vat_mode === 'assujetti' ? r2((net * Number(v.vat_rate || 0)) / 100) : 0;
    const total = r2(net + vat);
    return { gross, offered: r2(gross - sub), subtotal: sub, discount, net, vat, total, deposit: r2((total * Number(v.deposit_pct || 0)) / 100), options_left: r2(opt) };
  }
  // Les anciens devis n'avaient pas encore « valeur totale » et « offert »
  const fill = (t) => ({ ...t, gross: t.gross ?? t.subtotal, offered: t.offered ?? 0 });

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
      h('p', {}, 'Une question ? ', h('a', { href: `mailto:${C.email || 'bordzz.asso@gmail.com'}`, text: C.email || 'bordzz.asso@gmail.com' }))));
  }

  printBtn.addEventListener('click', () => window.print());

  /* ======================================================================
     MORCEAUX COMMUNS DU DOCUMENT
     ====================================================================== */
  const crops = () => ['tl', 'tr', 'bl', 'br'].map((c) => h('span', { class: `crop crop--${c}`, 'aria-hidden': 'true' }));

  // En-tête : l'association à gauche ; à droite, le type de document, son numéro et ses dates
  function docHead(org, kind, number, meta) {
    return h('header', { class: 'doc__head' },
      h('div', { class: 'doc__brand' },
        h('span', { class: 'mark', role: 'img', 'aria-label': org.name || 'BORDZZ.' }),
        h('p', { class: 'doc__org' },
          h('b', { text: org.name }), h('br'),
          org.address, h('br'),
          [org.email, org.phone].filter(Boolean).join(' · '),
          org.website ? [h('br'), org.website] : null)),
      h('div', { class: 'doc__kind' },
        h('h1', { class: 'doc__type', text: kind }),
        h('p', { class: 'doc__no', text: `N° ${number}` }),
        h('dl', { class: 'doc__meta' }, meta.map(([a, b]) => [h('dt', { text: a }), h('dd', { text: b })]))));
  }

  // Le destinataire, dans un encadré
  function toBlock(c, label = 'Destinataire') {
    const lines = [c.name && c.org ? c.name : '', c.address, c.siren ? `SIREN ${c.siren}` : ''].filter(Boolean);
    return h('div', { class: 'doc__to' },
      h('p', { class: 'doc__h', text: label }),
      h('p', { class: 'doc__to-name', text: c.org || c.name || '—' }),
      lines.length ? h('p', { class: 'doc__to-more', text: lines.join('\n') }) : null);
  }

  // « Réf. : couverture vidéo — Wingrow Festival — 11 – 12 septembre 2027 »
  function refLine(v, client) {
    const bits = [v.title, client.org || client.name, dateRange(v.event_date, v.event_end)].filter(Boolean);
    return bits.length ? h('p', { class: 'doc__ref' }, h('b', { text: 'Réf. : ' }), bits.join(' — ')) : null;
  }

  // Événement et livrables, côte à côte
  function eventCols(v) {
    const when = [dateRange(v.event_date, v.event_end), v.event_place].filter(Boolean).join(' · ');
    const items = String(v.deliverables || '').split('\n').map((x) => x.replace(/^[\s•\-–·*]+/, '').trim()).filter(Boolean);
    const ev = when || v.event_note ? h('div', {}, h('h2', { class: 'doc__h is-red', text: 'Événement' }),
      when ? h('p', { text: when }) : null, v.event_note ? h('p', { text: v.event_note }) : null) : null;
    const dl = items.length ? h('div', {}, h('h2', { class: 'doc__h is-red', text: 'Livrables' }), h('ul', { class: 'doc__deliv' }, items.map((x) => h('li', { text: x })))) : null;
    if (!ev && !dl) return null;
    return h('section', { class: 'doc__cols' }, ev, dl);
  }

  /* ---------- Le tableau des lignes ---------- */
  // sel = options choisies (indices) ; editable = cases à cocher actives
  function linesTable(lines, v, { sel = null, editable = false, onToggle = null } = {}) {
    const ht = v.vat_mode === 'assujetti' ? ' HT' : '';
    const on = (l, i) => !l.optional || (sel ? sel.has(i) : !!l.included);
    const anyDiscount = lines.some((l) => isItem(l) && Number(l.discount) > 0);
    const cols = anyDiscount ? 6 : 5;
    // Les parties qui ont au moins une ligne (une partie vide n'est pas montrée)
    const filled = new Set();
    let sec = null;
    lines.forEach((l, i) => { if (l.kind === 'section') sec = i; else if (sec !== null) filled.add(sec); });
    const nSecs = filled.size;
    const body = h('tbody');
    let open = null; // la partie en cours, pour son sous-total
    const closeSection = () => {
      if (open === null || nSecs < 2) return;
      body.append(h('tr', { class: 'secsum', 'data-secsum': open },
        h('td', { colspan: String(cols - 1) }, `Sous-total ${lower1(lines[open].label)}`), h('td', { class: 'amount' })));
    };
    lines.forEach((l, i) => {
      if (l.kind === 'section') {
        closeSection();
        open = filled.has(i) ? i : null;
        if (open !== null) body.append(h('tr', { class: 'sec' }, h('td', { colspan: String(cols) }, l.label)));
        return;
      }
      if (l.kind === 'note') {
        body.append(h('tr', { class: 'note' }, h('td', { colspan: String(cols) }, l.label)));
        return;
      }
      const isOn = on(l, i);
      const d = Number(l.discount || 0);
      let label;
      if (l.optional && (editable || sel)) {
        const box = h('input', { type: 'checkbox', 'data-i': i, checked: isOn, disabled: !editable, 'aria-label': `Option : ${l.label}` });
        if (onToggle) box.addEventListener('change', () => onToggle(i, box.checked));
        label = h('label', { class: 'opt' }, box, h('span', {},
          h('span', { class: 'line__label', text: l.label }), h('span', { class: 'tag', text: 'Option' }),
          l.description ? h('span', { class: 'line__desc', text: l.description }) : null,
          !isOn ? h('span', { class: 'off-note', text: editable ? 'Non retenue : cochez pour l\'ajouter' : 'Option non retenue' }) : null));
      } else {
        label = h('span', {}, h('span', { class: 'line__label', text: l.label }),
          l.description ? h('span', { class: 'line__desc', text: l.description }) : null);
      }
      body.append(h('tr', { class: isOn ? '' : 'is-off' },
        h('td', {}, label),
        h('td', { class: 'qty' }, num(l.qty)),
        h('td', { class: 'unit' }, l.unit || ''),
        h('td', { class: 'pu', 'data-qty': `${num(l.qty)} ${l.unit || ''} ×` }, eur(l.unit_price)),
        anyDiscount ? h('td', { class: `disc${d ? ' is-gift' : ''}` }, d ? pct(d) : '—') : null,
        h('td', { class: `amount${d >= 100 ? ' is-gift' : ''}` }, d >= 100 ? 'Offert' : eur(lineNet(l)), d > 0 && d < 100 ? h('small', { text: ` (−${pct(d)})` }) : null)));
    });
    closeSection();
    const table = h('table', { class: 'lines' },
      h('thead', {}, h('tr', {}, h('th', { text: 'Désignation' }), h('th', { text: 'Qté' }), h('th', { class: 'unit', text: 'Unité' }), h('th', { text: `PU${ht}` }),
        anyDiscount ? h('th', { text: 'Remise' }) : null, h('th', { text: `Total${ht}` }))),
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
      const c = root.querySelector(`tr[data-secsum="${sec}"] .amount`);
      if (c) c.textContent = eur(sum);
    };
    lines.forEach((l, i) => {
      if (l.kind === 'section') { flush(); sec = i; sum = 0; return; }
      if (!isItem(l)) return;
      if (!l.optional || (sel ? sel.has(i) : !!l.included)) sum += lineNet(l);
    });
    flush();
  }

  // L'encadré « Ce que nous offrons » : les lignes offertes ou remisées, et le mot de l'équipe
  function giftBox(lines, t, v, client) {
    if (!(Number(t.offered) > 0)) return null;
    const parts = lines.filter((l) => isItem(l) && Number(l.discount) > 0 && (!l.optional || l.included))
      .map((l) => `${l.label} (${eur(r2(lineGross(l) - lineNet(l)))})`);
    const to = client.org || client.name;
    return h('div', { class: 'gift' },
      h('p', { class: 'gift__h' }, `Ce que nous offrons${to ? ` à ${to}` : ''} : `, h('b', { text: eur(t.offered) })),
      parts.length ? h('p', { text: `${parts.join(', ')}.` }) : null,
      v.gift_note ? h('p', { text: v.gift_note }) : null);
  }

  // Les totaux : valeur totale, offert, remise, TVA, net à payer
  function sumTable(t, v, { deposit = true, extra = [] } = {}) {
    const rows = [];
    const ttc = v.vat_mode === 'assujetti';
    if (Number(t.offered) > 0) {
      rows.push([`Valeur totale de la prestation${ttc ? ' (HT)' : ''}`, eur(t.gross)]);
      rows.push(['Offert', minus(t.offered), 'is-gift']);
    } else if (Number(t.discount) > 0 || ttc) {
      rows.push([ttc ? 'Sous-total HT' : 'Sous-total', eur(t.subtotal)]);
    }
    if (Number(t.discount) > 0) {
      rows.push([`Remise ${pct(v.discount_pct)}${v.discount_label ? ` · ${v.discount_label}` : ''}`, minus(t.discount)]);
    }
    if (ttc) {
      rows.push(['Total HT', eur(t.net)]);
      rows.push([`TVA ${pct(v.vat_rate)}`, eur(t.vat)]);
    }
    rows.push(extra.length ? [ttc ? 'Total TTC' : 'Total', eur(t.total), 'is-strong'] : ['Net à payer', eur(t.total), 'is-total']);
    if (deposit && Number(v.deposit_pct) > 0 && Number(t.deposit) > 0) {
      rows.push([`Acompte à la signature (${pct(v.deposit_pct)})`, eur(t.deposit), 'is-soft']);
      rows.push(['Solde à la livraison', eur(r2(t.total - t.deposit)), 'is-soft']);
    }
    rows.push(...extra);
    return h('table', { class: 'totals' }, h('tbody', {}, rows.map(([a, b, c]) => h('tr', { class: c || '' }, h('td', { text: a }), h('td', { text: b })))));
  }

  function vatMention(org, v) {
    if (v.vat_mode === 'assujetti') return org.vat_number ? `N° de TVA intracommunautaire : ${org.vat_number}` : '';
    return org.vat_mention || 'TVA non applicable, art. 293 B du CGI';
  }

  // Pénalités de retard : mentions obligatoires entre professionnels (Code de commerce, L441-10 et D441-5)
  function lateTerms(isPro) {
    return isPro
      ? 'En cas de retard de paiement : pénalités au taux appliqué par la Banque centrale européenne à son opération de refinancement la plus récente, majoré de 10 points, et indemnité forfaitaire pour frais de recouvrement de 40 € (art. L441-10 et D441-5 du Code de commerce). Pas d\'escompte pour paiement anticipé.'
      : 'En cas de retard de paiement, des pénalités au taux de l\'intérêt légal pourront être appliquées. Pas d\'escompte pour paiement anticipé.';
  }

  function payText(org, ref) {
    if (!org.iban) return 'Règlement par virement.';
    return `Règlement par virement · IBAN ${org.iban}${org.bic ? ` · BIC ${org.bic}` : ''}${ref ? ` · référence ${ref}` : ''}.`;
  }

  const para = (title, text, cls = '') => (text ? h('p', { class: `terms__p ${cls}` }, title ? h('b', { text: `${title} ` }) : null, text) : null);

  function footer(org) {
    return h('footer', { class: 'doc__foot' },
      [org.name, org.legal_form, org.address, org.siret ? `SIRET ${org.siret}` : '', org.rna ? `RNA ${org.rna}` : '', org.ape ? `APE ${org.ape}` : '', org.email]
        .filter(Boolean).join(' · '));
  }

  // Les cases à signer, sur papier
  function signBoxes(org, client) {
    return h('div', { class: 'sign print-only' },
      h('div', { class: 'sign__box' }, h('b', { text: `Pour ${org.name || 'BORDZZ.'}` }), h('br'), 'Date et signature'),
      h('div', { class: 'sign__box' }, h('b', { text: `Bon pour accord${client.org || client.name ? ` — ${client.org || client.name}` : ''}` }), h('br'), 'Date, signature et cachet'));
  }

  /* ======================================================================
     LE DEVIS
     ====================================================================== */
  const STATUS = {
    sent: 'En attente de votre accord', viewed: 'En attente de votre accord', accepted: 'Accepté', invoiced: 'Accepté · facturé',
    paid: 'Accepté · réglé', refused: 'Refusé', expired: 'Expiré', draft: 'Brouillon',
  };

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

  function renderQuote(v) {
    const org = v.org || {};
    const client = v.client || {};
    const open = ['sent', 'viewed', 'draft'].includes(v.status) && (PREVIEW || v.status !== 'draft');
    const sel = new Set(v.lines.map((l, i) => (l.optional && l.included ? i : -1)).filter((i) => i >= 0));
    const curLines = () => v.lines.map((l, i) => ({ ...l, included: !l.optional || sel.has(i) }));
    let t = open ? totals(curLines(), v) : fill(v.totals);

    document.title = `Devis ${v.number} · ${org.name || 'BORDZZ.'}`;
    put(barState, `Devis ${v.number} · `, h('b', { text: STATUS[v.status] || '' }));
    contact.hidden = !org.email;
    contact.href = `mailto:${org.email}?subject=${encodeURIComponent(`Devis ${v.number}`)}`;

    const sumBox = h('div', { class: 'sum' });
    const recap = h('p', { class: 'accept__recap' });
    const dockTotal = $('[data-dock-total]');
    const goBtn = h('button', { class: 'btn btn--rec accept__go', type: 'submit' }, 'Bon pour accord');
    const hasOptions = v.lines.some((l) => l.optional);

    function refresh() {
      t = open ? totals(curLines(), v) : fill(v.totals);
      put(sumBox, giftBox(curLines(), t, v, client) || h('div'), h('div', { class: 'sum__right' }, sumTable(t, v), h('p', { class: 'sum__vat', text: vatMention(org, v) })));
      const chosen = v.lines.filter((l, i) => l.optional && sel.has(i)).map((l) => l.label);
      const ttc = v.vat_mode === 'assujetti' ? ' TTC' : '';
      put(recap,
        'Net à payer : ', h('b', { text: `${eur(t.total)}${ttc}` }),
        Number(t.deposit) > 0 ? ` · acompte de ${eur(t.deposit)} à la signature` : '', h('br'),
        hasOptions ? `Options retenues : ${chosen.length ? chosen.join(', ') : 'aucune'}` : '');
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
    const meta = [['Émis le', dShort(v.date)]];
    if (open || v.status === 'expired') meta.push(['Valable jusqu\'au', dShort(v.valid_until)]);
    if (v.revision > 0) meta.push(['Révision', String(v.revision)]);

    // Conditions
    const terms = h('section', { class: 'terms', 'aria-label': 'Conditions' },
      h('h2', { class: 'doc__h', text: 'Conditions' }),
      para('Paiement.', `${Number(v.deposit_pct) > 0 ? `Acompte de ${pct(v.deposit_pct)} à la signature (${eur(t.deposit)}), solde à la livraison. ` : 'À la livraison. '}${payText(org)} Factures payables à ${org.payment_days || 30} jours au plus.`),
      para('Retours.', `${v.rounds_allowed} tour${v.rounds_allowed > 1 ? 's' : ''} de retours compris, dans l'espace client BORDZZ : vous commentez chaque version du montage directement sur la vidéo.`),
      v.notes ? h('div', { class: 'terms__notes' }, String(v.notes).split(/\n\s*\n|\n/).map((x) => x.trim()).filter(Boolean).map((x) => h('p', { class: 'terms__p', text: x }))) : null,
      para('Validité.', `Ce devis est valable jusqu'au ${dLong(v.valid_until)}.`),
      para('Conditions générales.', org.terms, 'is-small'),
      para('Retard de paiement.', lateTerms(client.is_pro !== false), 'is-small'));

    // Accord, refus, ou tampon
    let accept;
    if (['accepted', 'invoiced', 'paid'].includes(v.status)) {
      accept = h('div', { class: 'stamp', id: 'accord' },
        h('span', { class: 'stamp__h', text: 'Bon pour accord' }),
        h('span', { class: 'stamp__t', text: `${v.accepted_name} · le ${dTime(v.accepted_at)}` }),
        h('span', { class: 'stamp__t', text: `Montant accepté : ${eur(v.totals.total)}${v.vat_mode === 'assujetti' ? ' TTC' : ''}` }));
    } else if (v.status === 'refused') {
      accept = h('p', { class: 'banner', id: 'accord' }, h('b', { text: 'Devis refusé' }), ` le ${dLong(v.refused_at)}. Un autre projet ? Écrivez-nous, avec plaisir.`);
    } else if (v.status === 'expired') {
      accept = h('div', { id: 'accord' },
        h('p', { class: 'banner' }, h('b', { text: 'Ce devis a expiré' }), ` le ${dLong(v.valid_until)}. Écrivez-nous à ${org.email}, ou ci-dessous : nous le prolongeons volontiers.`),
        requestBox(v));
    } else {
      const name = h('input', { type: 'text', name: 'name', autocomplete: 'name', maxlength: '120', required: true, disabled: PREVIEW });
      const ok = h('input', { type: 'checkbox', required: true, disabled: PREVIEW });
      const who = client.org ? ` et je suis habilité·e à engager ${client.org}` : '';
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
          const nv = await rpc('quote_accept', { p_token: TOKEN, p_name: name.value.trim(), p_options: [...sel], p_revision: Number(v.revision || 0) });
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

      accept = h('section', { class: 'accept no-print', id: 'accord', 'aria-labelledby': 'accord-h' },
        h('h2', { class: 'accept__h', id: 'accord-h', text: 'Bon pour accord' }),
        h('p', { class: 'accept__lead', text: hasOptions ? 'Cochez les options qui vous intéressent dans le tableau : le total se met à jour. Puis donnez votre accord ici.' : 'Tout vous convient ? Donnez votre accord ici, en une minute.' }),
        form, requestBox(v), refuse);
    }

    const sheet = h('article', { class: 'sheet', 'aria-label': `Devis ${v.number}` },
      crops(),
      docHead(org, 'Devis', v.number, meta),
      h('div', { class: 'doc__top' }, toBlock(client)),
      refLine(v, client),
      eventCols(v),
      v.intro ? h('p', { class: 'doc__intro', text: v.intro }) : null,
      linesTable(v.lines, v, { sel, editable: open, onToggle: toggle }),
      sumBox,
      terms,
      accept,
      ['accepted', 'invoiced', 'paid'].includes(v.status) ? null : signBoxes(org, client),
      footer(org));

    put(desk, sheet, docsList(v));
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
    put(barState, `${kind} ${inv.number} · `, h('b', { text: invStatus(inv).text }));
    contact.hidden = !org.email;
    contact.href = `mailto:${org.email}?subject=${encodeURIComponent(`${kind} ${inv.number}`)}`;
    dock.hidden = true;

    const meta = [['Émise le', dShort(inv.issued_at)]];
    if (inv.kind !== 'avoir') meta.push(['Échéance', inv.due && inv.due > String(inv.issued_at).slice(0, 10) ? dShort(inv.due) : 'À réception']);
    meta.push(['Devis', s.quote_number || v.number]);
    if (inv.kind === 'avoir') meta.push(['Annule', s.refers_to_number || '']);

    let body;
    const ht = ttc ? ' HT' : '';
    if (inv.kind === 'acompte' || inv.kind === 'avoir') {
      const label = inv.kind === 'acompte'
        ? `Acompte de ${pct(s.deposit_pct)} à la signature · devis ${s.quote_number} accepté le ${dLong(s.accepted_at)}`
        : `Annulation de la ${KIND[s.refers_to_kind] ? KIND[s.refers_to_kind].toLowerCase() : 'facture'} ${s.refers_to_number} du ${dLong(s.refers_to_date)}`;
      const desc = inv.kind === 'acompte'
        ? `${s.title || 'Production vidéo'} · net à payer du devis : ${eur(s.totals && s.totals.total)}${ttc ? ' TTC' : ''}`
        : `Motif : ${s.reason || '—'}`;
      body = [
        h('table', { class: 'lines' },
          h('thead', {}, h('tr', {}, h('th', { text: 'Désignation' }), h('th', { text: 'Qté' }), h('th', { class: 'unit', text: 'Unité' }), h('th', { text: `PU${ht}` }), h('th', { text: `Total${ht}` }))),
          h('tbody', {}, h('tr', {},
            h('td', {}, h('span', { class: 'line__label', text: label }), h('span', { class: 'line__desc', text: desc })),
            h('td', { class: 'qty' }, '1'),
            h('td', { class: 'unit' }, 'forfait'),
            h('td', { class: 'pu', 'data-qty': '1 forfait ×' }, eur(inv.net)),
            h('td', { class: 'amount' }, eur(inv.net))))),
        h('div', { class: 'sum' }, h('div'), h('div', { class: 'sum__right' },
          h('table', { class: 'totals' }, h('tbody', {},
            ttc ? [h('tr', {}, h('td', { text: 'Total HT' }), h('td', { text: eur(inv.net) })),
              h('tr', {}, h('td', { text: `TVA ${pct(s.vat_rate)}` }), h('td', { text: eur(inv.vat) }))] : null,
            h('tr', { class: 'is-total' }, h('td', { text: inv.kind === 'avoir' ? 'Montant de l\'avoir' : 'Net à payer' }), h('td', { text: eur(inv.total) })))),
          h('p', { class: 'sum__vat', text: vatMention(org, s) }))),
      ];
    } else {
      const extra = [];
      if (inv.kind === 'solde') {
        (s.deposits || []).forEach((d) => extra.push([`Acompte facturé (${d.number} du ${dShort(d.issued_at)})`, minus(d.total)]));
        extra.push(['Net à payer', eur(inv.total), 'is-total']);
      }
      const tt = fill(s.totals || {});
      body = [
        linesTable(s.lines || [], s),
        h('div', { class: 'sum' }, giftBox(s.lines || [], tt, s, client) || h('div'), h('div', { class: 'sum__right' },
          sumTable(tt, s, { deposit: false, extra }), h('p', { class: 'sum__vat', text: vatMention(org, s) }))),
      ];
    }

    let state = null;
    if (inv.cancelled_at) state = h('p', { class: 'banner' }, h('b', { text: 'Facture annulée' }), ` par un avoir le ${dLong(inv.cancelled_at)}. Rien à régler pour cette facture.`);
    else if (inv.paid_at) state = h('div', { class: 'stamp stamp--ok' }, h('span', { class: 'stamp__h', text: 'Réglée' }), h('span', { class: 'stamp__t', text: `le ${dLong(inv.paid_at)}. Merci !` }));

    const terms = h('section', { class: 'terms', 'aria-label': 'Conditions' },
      h('h2', { class: 'doc__h', text: 'Conditions' }),
      inv.kind !== 'avoir' && !inv.paid_at && !inv.cancelled_at
        ? para('Règlement.', `${inv.due && inv.due > String(inv.issued_at).slice(0, 10) ? `Avant le ${dLong(inv.due)}.` : 'Dès réception.'} ${payText(org, inv.number)}`) : null,
      inv.kind === 'avoir' && s.was_paid ? para('Remboursement.', 'La facture annulée avait été réglée : le montant de cet avoir vous est remboursé ou déduit d\'une prochaine facture.') : null,
      para('Nature.', 'Prestation de services (production vidéo).'),
      s.event_date || s.event_place ? para('Date de la prestation.', [dateRange(s.event_date, s.event_end), s.event_place].filter(Boolean).join(' · ')) : null,
      inv.kind !== 'avoir' ? para('Retard de paiement.', lateTerms(client.is_pro !== false), 'is-small') : null);

    const sheet = h('article', { class: 'sheet', 'aria-label': `${kind} ${inv.number}` },
      crops(),
      docHead(org, kind, inv.number, meta),
      h('div', { class: 'doc__top' }, toBlock(client, 'Facturé à')),
      refLine(s, client),
      body, state, terms, footer(org));

    const back = h('a', { class: 'docs__back', href: `?t=${TOKEN}${TRACK ? '' : '&equipe'}` }, `← Retour au devis ${s.quote_number || v.number}`);
    put(desk, h('div', { class: 'docs no-print' }, back), sheet, docsList(v));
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
