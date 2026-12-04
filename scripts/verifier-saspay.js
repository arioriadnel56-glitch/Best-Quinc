'use strict';
// Contrôle la liaison avec SasPay : node scripts/verifier-saspay.js <identifiant-du-paiement-SasPay>
// 1) Faites un paiement de test (clé sk_test_…) depuis la page Abonnement et notez l'identifiant du paiement
//    (SasPay → Transactions, ou le champ « reference_transaction » de la table paiements après confirmation).
// 2) Lancez ce script : il doit afficher « Paiement confirmé » avec le montant net reçu.
require('../server/lib/env');
const settings = require('../server/lib/settings');
const saspay = require('../server/payments/saspay');

const id = process.argv[2];
if (!id) { console.error('Usage : node scripts/verifier-saspay.js <identifiant-du-paiement>'); process.exit(1); }

(async () => {
  const cfg = await settings.snapshot();
  if (!saspay.enabled(cfg)) { console.error("Clé API SasPay manquante : saisissez-la dans l'espace super admin (Paramètres) ou SASPAY_API_KEY."); process.exit(1); }
  console.log(`Environnement : ${cfg.saspay.sandbox ? 'sandbox (sk_test_…)' : 'production (sk_live_…)'}`);
  const r = await saspay.verify(cfg, id);
  console.log(r.ok ? `Paiement confirmé : ${r.montant} F CFA reçus (référence ${r.reference}).` : `Paiement NON confirmé (${r.echec ? 'échoué' : 'en attente'}).`);
  console.log('Réponse complète de SasPay :', JSON.stringify(r.brut, null, 2));
  process.exit(r.ok ? 0 : 2);
})().catch((e) => { console.error(e.message); process.exit(1); });
