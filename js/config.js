/* ==========================================================================
   BORDZZ — réglages du site
   Tout ce que l'équipe peut changer sans toucher au reste du code.
   Après une modification : changer le ?v= de config.js dans index.html.
   ========================================================================== */
window.BZ_CONFIG = {
  // Adresse qui reçoit les briefs
  email: 'bordzz.asso@gmail.com',

  brief: {
    // Envoi en ligne (ex. une adresse Formspree, ou plus tard notre base).
    // null : le brief s'ouvre dans la messagerie du visiteur, prêt à partir.
    endpoint: null,

    // Délai de réponse affiché après l'envoi, ex. 'sous 48 heures'.
    // null : rien n'est promis.
    reponse: null,

    // Les fourchettes de budget proposées au visiteur (à ajuster à vos prix).
    budgets: ['Moins de 300 €', '300 à 800 €', '800 à 1 500 €', 'Plus de 1 500 €', 'Je ne sais pas encore'],
  },

  // Disponibilités
  dispo: {
    // Petit message sur le bouton « Lancer un projet », ex. 'Dispo en mars'. null : rien.
    message: null,
    // Dates déjà prises, au format AAAA-MM-JJ, ex. ['2027-03-14', '2027-03-15'].
    // Si le visiteur choisit l'une d'elles, le brief le prévient gentiment.
    complet: [],
  },

  // Tarifs pour l'estimation affichée dans le brief. null : pas d'estimation.
  // Modèle à remplir (montants en euros) :
  // tarifs: {
  //   base: {                      // tournage d'une journée + montage du film principal, [min, max]
  //     aftermovie: [400, 700], clip: [500, 900], festival: [500, 900],
  //     concert: [350, 600], sport: [350, 600], autre: [350, 800],
  //   },
  //   duree: { demi: 0.6, '1j': 1, '2j': 1.8, '3j': 2.5 },          // multiplicateur selon le temps sur place
  //   livrables: { teaser: 80, vertical: 120, photos: 150, captation: 200, clip: 300, aftermovie: 250 },
  //   delai: { '1sem': 0.15, express: 0.3 },                      // majoration en cas d'urgence
  // },
  tarifs: null,

  // Statistiques (GoatCounter : sans cookies, pas de bandeau à afficher)
  stats: { goatcounter: 'bordzz' },

  // Espace client (retours sur les montages)
  espace: {
    // Clé « publishable » : publique par nature, ce sont les règles de la base (RLS) qui protègent les données
    supabaseUrl: 'https://ganvxtfuahzgnhnnxzxe.supabase.co',
    supabaseKey: 'sb_publishable_UoXdh83BVdcrNAyElKsNZg_bumTt2WS',
    // Bunny Stream : la bibliothèque des montages en cours de validation
    bunnyLibrary: '824782',
    // Nom d'hôte de diffusion (Bunny → Stream → la bibliothèque → API → « CDN Hostname »), ex. 'vz-1234abcd-567.b-cdn.net'
    bunnyCdn: 'vz-b56349e0-1c6.b-cdn.net',
  },
};
