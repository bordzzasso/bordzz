/* ==========================================================================
   BORDZZ — réglages du site
   Tout ce que l'équipe peut changer sans toucher au reste du code.
   Après une modification : changer le ?v= de config.js dans index.html.
   ========================================================================== */
window.BZ_CONFIG = {
  // Adresse de contact de l'association
  email: 'bordzz.asso@gmail.com',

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
