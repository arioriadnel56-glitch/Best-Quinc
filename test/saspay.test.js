'use strict';
const { calls, setHandler, getHandler, startServer } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('../server/lib/jwt');
const settings = require('../server/lib/settings');
const saspay = require('../server/payments/saspay');

const cfg = (sandbox = true) => ({ saspay: { apiKey: sandbox ? 'sk_test_cle123456' : 'sk_live_cle123456', webhookSecret: 'whsec_x', sandbox } });

// Réponse SasPay dans son enveloppe { success, data, code }
const ok = (data, status = 200) => ({ ok: status < 400, status, json: async () => ({ success: true, data, code: status }) });
const ko = (status, error) => ({ ok: false, status, json: async () => ({ success: false, error, code: status }) });

// Remplace fetch pour api.saspay.me / sandbox-api.saspay.me uniquement ; le reste (appels vers le serveur de test) passe normalement
function simulerSasPay(route) {
  const reel = global.fetch;
  const vus = [];
  global.fetch = async (url, opts = {}) => {
    if (!/saspay\.me/.test(String(url))) return reel(url, opts);
    const v = { url: String(url), methode: opts.method || 'GET', entetes: opts.headers || {}, corps: opts.body ? JSON.parse(opts.body) : null };
    vus.push(v);
    return route(v);
  };
  return { vus, restaurer: () => { global.fetch = reel; } };
}

// ---------------------------------------------------------------- Adaptateur
test('SasPay : activé seulement avec une clé API ; aucune clé ne part vers le navigateur', () => {
  assert.equal(saspay.enabled(cfg()), true);
  assert.equal(saspay.enabled({ saspay: { apiKey: '' } }), false);
  assert.deepEqual(saspay.publicConfig(cfg(true)), { sandbox: true });
  assert.deepEqual(saspay.publicConfig(cfg(false)), { sandbox: false });
});

test('SasPay : la clé détermine l\'environnement (sk_test_ = sandbox, sk_live_ = production)', async () => {
  const s = simulerSasPay(() => ok({ status: 'SUCCESS', id: 'p1', net_amount: '5000.00' }));
  try {
    await saspay.verify(cfg(true), 'p1');
    await saspay.verify(cfg(false), 'p1');
  } finally { s.restaurer(); }
  assert.equal(s.vus[0].url, 'https://sandbox-api.saspay.me/api/v1/payments/p1/verify/');
  assert.equal(s.vus[1].url, 'https://api.saspay.me/api/v1/payments/p1/verify/');
  assert.equal(s.vus[0].entetes.Authorization, 'Bearer sk_test_cle123456');
  assert.equal(s.vus[1].entetes.Authorization, 'Bearer sk_live_cle123456');
});

test('SasPay : session de paiement créée avec montant décimal en XOF, adresse de retour, métadonnées et frais à la charge du payeur', async () => {
  const s = simulerSasPay(() => ok({ id: 'cs_1', checkout_url: 'https://checkout.saspay.me/pay/abc' }, 201));
  let r;
  try {
    r = await saspay.creerSession(cfg(), { paiement: { id: 21, entreprise_id: 9, montant: 5000 }, libelle: 'Abonnement', retour: 'https://app.test/app/z/?paiement=21#/abonnement', client: { email: 'a@b.fr', nom: 'Awa' } });
  } finally { s.restaurer(); }
  assert.deepEqual(r, { id: 'cs_1', url: 'https://checkout.saspay.me/pay/abc' });
  assert.equal(s.vus[0].methode, 'POST');
  assert.equal(s.vus[0].url, 'https://sandbox-api.saspay.me/api/v1/checkout-sessions/');
  assert.deepEqual(s.vus[0].corps, {
    amount: '5000.00', currency: 'XOF', description: 'Abonnement', return_url: 'https://app.test/app/z/?paiement=21#/abonnement',
    customer_email: 'a@b.fr', customer_name: 'Awa', metadata: { paiement_id: '21', entreprise_id: '9' }, fee_charge_mode: 'ADD_ON',
  });
});

test('SasPay : une page de paiement hors saspay.me est refusée (jamais de redirection vers un domaine inattendu)', async () => {
  const s = simulerSasPay(() => ok({ id: 'cs_2', checkout_url: 'https://pirate.example/pay' }, 201));
  try {
    await assert.rejects(() => saspay.creerSession(cfg(), { paiement: { id: 1, entreprise_id: 1, montant: 5000 }, retour: 'https://a.test/' }), /page de paiement valide/);
  } finally { s.restaurer(); }
});

test('SasPay : erreurs de l\'API → message clair, jamais de succès', async () => {
  let s = simulerSasPay(() => ko(401, { message: 'Invalid API key', code: 'invalid_api_key' }));
  try { await assert.rejects(() => saspay.verify(cfg(), 'p1'), /Clé API SasPay refusée/); } finally { s.restaurer(); }
  s = simulerSasPay(() => ko(400, { amount: ['Montant minimum : 200 XOF.'] }));
  try { await assert.rejects(() => saspay.verify(cfg(), 'p1'), /amount : Montant minimum/); } finally { s.restaurer(); }
  const reel = global.fetch;
  global.fetch = async () => { throw new Error('réseau coupé'); };
  try { await assert.rejects(() => saspay.verify(cfg(), 'p1'), /SasPay ne répond pas/); } finally { global.fetch = reel; }
  await assert.rejects(() => saspay.verify({ saspay: { apiKey: '' } }, 'p1'), /n'est pas configuré/);
});

test('SasPay : vérification = statut SUCCESS, montant NET reçu, devise XOF', async () => {
  const verifier = async (data) => {
    const s = simulerSasPay(() => ok(data));
    try { return await saspay.verify(cfg(), 'p1'); } finally { s.restaurer(); }
  };
  let v = await verifier({ id: 'p1', status: 'SUCCESS', currency: 'XOF', net_amount: '5000.00', debited_amount: '5150.00', amounts: { charged: '5150.00' } });
  assert.equal(v.ok, true); assert.equal(v.montant, 5000); assert.equal(v.reference, 'p1');
  v = await verifier({ id: 'p1', status: 'PENDING', net_amount: '5000.00' });
  assert.equal(v.ok, false); assert.equal(v.echec, false);
  v = await verifier({ id: 'p1', status: 'FAILED' });
  assert.equal(v.ok, false); assert.equal(v.echec, true);
  v = await verifier({ id: 'p1', status: 'SUCCESS', currency: 'EUR', net_amount: '5000.00' });
  assert.equal(v.ok, false, 'une autre devise n\'est jamais acceptée');
  v = await verifier({ id: 'p1', status: 'SUCCESS', amounts: { net_amount: '4800.00' } });
  assert.equal(v.montant, 4800, 'montant net lu aussi dans « amounts »');
  v = await verifier({ id: 'p1', status: 'SUCCESS' });
  assert.ok(Number.isNaN(v.montant), 'sans montant, la comparaison au prix échoue : jamais d\'abonnement offert');
});

test('SasPay : le paiement d\'une session est retrouvé par l\'état, sinon par le détail de la session', async () => {
  let s = simulerSasPay((v) => ok(v.url.endsWith('/status/') ? { status: 'COMPLETED', transaction: { id: 'pay_7' } } : {}));
  try { assert.deepEqual(await saspay.transactionDeSession(cfg(), 'cs_1'), { transactionId: 'pay_7', statut: 'COMPLETED' }); } finally { s.restaurer(); }
  s = simulerSasPay((v) => (v.url.endsWith('/status/') ? ok({ status: 'PAID' }) : ok({ status: 'PAID', transaction: 'pay_8' })));
  try { assert.equal((await saspay.transactionDeSession(cfg(), 'cs_1')).transactionId, 'pay_8'); } finally { s.restaurer(); }
  s = simulerSasPay((v) => (v.url.endsWith('/status/') ? ok({ status: 'PENDING', transaction: null }) : ko(404, { message: 'x' })));
  try { assert.equal((await saspay.transactionDeSession(cfg(), 'cs_1')).transactionId, '', 'pas encore payé'); } finally { s.restaurer(); }
  assert.deepEqual(await saspay.verifierPaiement(cfg(), { reference_session: null }), { ok: false, attente: true });
});

// ---------------------------------------------------------------- Signature du webhook
test('webhook SasPay : HMAC-SHA256 de « horodatage.corps », tolérance de 5 minutes, comparaison stricte', () => {
  const secret = 'whsec_abc123';
  const corps = '{"event":"payment.succeeded","data":{"id":"p1"}}';
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${corps}`).digest('hex');
  assert.equal(saspay.verifierSignature(secret, { signature: sig, horodatage: ts, corps }).ok, true);
  assert.equal(saspay.verifierSignature(secret, { signature: `sha256=${sig.toUpperCase()}`, horodatage: ts, corps }).ok, true, 'préfixe et casse tolérés');
  assert.equal(saspay.verifierSignature(secret, { signature: sig, horodatage: ts, corps: corps.replace('p1', 'p2') }).raison, 'signature_invalide', 'corps modifié');
  assert.equal(saspay.verifierSignature('autre-secret', { signature: sig, horodatage: ts, corps }).raison, 'signature_invalide');
  assert.equal(saspay.verifierSignature(secret, { signature: sig, horodatage: String(Number(ts) - 600), corps }).raison, 'horodatage_perime', 'rejeu d\'une ancienne notification');
  assert.equal(saspay.verifierSignature(secret, { signature: sig, horodatage: ts, corps, maintenant: (Number(ts) + 299) * 1000 }).ok, true);
  assert.equal(saspay.verifierSignature(secret, { signature: sig, horodatage: 'pas-une-date', corps }).raison, 'horodatage_invalide');
  assert.equal(saspay.verifierSignature('', { signature: sig, horodatage: ts, corps }).raison, 'non_configure');
  assert.equal(saspay.verifierSignature(secret, { signature: '', horodatage: ts, corps }).raison, 'en_tetes_manquants');
  const tsMs = String(Date.now());
  const sigMs = crypto.createHmac('sha256', secret).update(`${tsMs}.${corps}`).digest('hex');
  assert.equal(saspay.verifierSignature(secret, { signature: sigMs, horodatage: tsMs, corps }).ok, true, 'horodatage en millisecondes accepté');
});

// ---------------------------------------------------------------- Parcours complet : initier → payer chez SasPay → confirmer
const OWNER = { id: 4, entreprise_id: 9, nom_complet: 'Awa Zinsou', email: 'awa@zinsou.bj', role: 'proprietaire', actif: true, entreprise_statut: 'actif' };

function baseSimulee({ paiement }) {
  const etat = { paiement: { id: 21, entreprise_id: 9, agregateur: 'saspay', montant: 5000, statut: 'en_attente', plan: 'mensuel', jours: 30, reference_session: null, ...paiement } };
  setHandler(async (sql, params) => {
    if (sql.includes('FROM utilisateurs u JOIN entreprises')) return { rows: [OWNER] };
    if (sql.includes('FROM plateforme_parametres')) return { rows: [{ cle: 'saspay_api_key', valeur: settings.encrypt('sk_test_CLE_DE_TEST_123') }] };
    if (sql.includes('FROM payment_providers')) return { rows: [] };
    if (sql.includes('INSERT INTO paiements')) return { rows: [{ id: 21 }] };
    if (sql.includes('UPDATE paiements SET reference_session')) { etat.paiement.reference_session = params[0]; return { rows: [], rowCount: 1 }; }
    if (sql.includes('FROM paiements') && sql.includes('reference_session FROM paiements')) return { rows: [etat.paiement] };
    if (sql.includes('FOR UPDATE')) return { rows: [{ statut: etat.paiement.statut }] };
    if (sql.includes('INSERT INTO abonnements')) return { rows: [{ id: 77 }] };
    if (sql.includes("SET statut = 'reussi'")) { etat.paiement.statut = 'reussi'; etat.reference = params[0]; return { rows: [], rowCount: 1 }; }
    if (sql.includes('FROM abonnements')) return { rows: [{ id: 77, date_fin: '2099-01-01' }] };
    return { rows: [] };
  });
  return etat;
}

test('parcours : initier crée la session SasPay et renvoie la page de paiement ; l\'adresse de retour est contrôlée', async () => {
  const srv = await startServer();
  const etat = baseSimulee({});
  const tok = jwt.sign({ sub: 4 }, process.env.JWT_SECRET);
  const h = { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' };
  const s = simulerSasPay(() => ok({ id: 'cs_1', checkout_url: 'https://checkout.saspay.me/pay/abc' }, 201));
  try {
    const retour = `${srv.base}/app/zinsou/`;
    const r = await fetch(`${srv.base}/api/abonnement/initier`, { method: 'POST', headers: h, body: JSON.stringify({ agregateur: 'saspay', plan: 'mensuel', retour }) });
    assert.equal(r.status, 201);
    const j = await r.json();
    assert.equal(j.checkout_url, 'https://checkout.saspay.me/pay/abc');
    assert.equal(j.paiement_id, 21);
    assert.equal(j.montant, 5000);
    assert.equal(etat.paiement.reference_session, 'cs_1', 'la session est rattachée à NOTRE paiement');
    assert.equal(s.vus[0].corps.return_url, `${retour}?paiement=21#/abonnement`);
    assert.equal(s.vus[0].corps.amount, '5000.00', 'prix lu côté serveur');
    assert.equal(s.vus[0].corps.customer_email, 'awa@zinsou.bj');

    // un prix envoyé par le navigateur n'est jamais pris en compte ; une adresse de retour étrangère est refusée
    const r2 = await fetch(`${srv.base}/api/abonnement/initier`, { method: 'POST', headers: h, body: JSON.stringify({ agregateur: 'saspay', plan: 'mensuel', montant: 1, retour: 'https://pirate.example/app/' }) });
    assert.equal(r2.status, 400);
    const r3 = await fetch(`${srv.base}/api/abonnement/initier`, { method: 'POST', headers: h, body: JSON.stringify({ agregateur: 'kkiapay', plan: 'mensuel', retour }) });
    assert.equal(r3.status, 400, 'les anciens agrégateurs ne sont plus acceptés');
  } finally { s.restaurer(); await srv.close(); }
});

test('parcours : confirmer — pas encore payé → 202 ; payé et vérifié → abonnement activé une seule fois', async () => {
  const srv = await startServer();
  const etat = baseSimulee({ paiement: { reference_session: 'cs_1' } });
  const tok = jwt.sign({ sub: 4 }, process.env.JWT_SECRET);
  const h = { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' };
  const confirmer = () => fetch(`${srv.base}/api/abonnement/confirmer`, { method: 'POST', headers: h, body: JSON.stringify({ paiement_id: 21, transaction_id: 'ID-D-UN-AUTRE-CLIENT' }) });
  let paye = false;
  const s = simulerSasPay((v) => {
    if (v.url.endsWith('/checkout-sessions/cs_1/status/')) return ok(paye ? { status: 'COMPLETED', transaction: { id: 'pay_9' } } : { status: 'PENDING', transaction: null });
    if (v.url.endsWith('/checkout-sessions/cs_1/')) return ok({ status: 'PENDING', transaction: null });
    if (v.url.endsWith('/payments/pay_9/verify/')) return ok({ id: 'pay_9', status: 'SUCCESS', currency: 'XOF', net_amount: '5000.00' });
    return ko(404, { message: 'inconnu' });
  });
  try {
    let r = await confirmer();
    assert.equal(r.status, 202);
    assert.equal((await r.json()).en_attente, true);
    assert.equal(calls.filter((c) => c.sql.includes('INSERT INTO abonnements')).length, 0, 'rien d\'activé avant le paiement');

    paye = true;
    r = await confirmer();
    assert.equal(r.status, 200);
    assert.equal((await r.json()).en_attente, false);
    assert.equal(etat.paiement.statut, 'reussi');
    assert.equal(etat.reference, 'pay_9', 'la référence vient de SasPay, pas du navigateur');
    assert.equal(calls.filter((c) => c.sql.includes('INSERT INTO abonnements')).length, 1);
    assert.ok(!s.vus.some((v) => v.url.includes('ID-D-UN-AUTRE-CLIENT')), 'l\'identifiant fourni par le navigateur n\'est jamais utilisé');

    // déjà confirmé : idempotent, aucune seconde période
    r = await confirmer();
    assert.equal(r.status, 200);
    assert.equal(calls.filter((c) => c.sql.includes('INSERT INTO abonnements')).length, 1);
  } finally { s.restaurer(); await srv.close(); }
});

test('parcours : montant net insuffisant ou paiement échoué → aucun abonnement', async () => {
  const srv = await startServer();
  baseSimulee({ paiement: { reference_session: 'cs_1' } });
  const tok = jwt.sign({ sub: 4 }, process.env.JWT_SECRET);
  const h = { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' };
  const confirmer = () => fetch(`${srv.base}/api/abonnement/confirmer`, { method: 'POST', headers: h, body: JSON.stringify({ paiement_id: 21 }) });
  let verif = { id: 'pay_9', status: 'SUCCESS', currency: 'XOF', net_amount: '4000.00' };
  const s = simulerSasPay((v) => (v.url.endsWith('/status/') ? ok({ status: 'COMPLETED', transaction: 'pay_9' }) : ok(verif)));
  try {
    calls.length = 0;
    let r = await confirmer();
    assert.equal(r.status, 400);
    assert.match((await r.json()).erreur, /inférieur/);
    verif = { id: 'pay_9', status: 'FAILED' };
    r = await confirmer();
    assert.equal(r.status, 400);
    assert.equal((await r.json()).code, 'PAIEMENT_NON_CONFIRME');
    assert.equal(calls.filter((c) => c.sql.includes('INSERT INTO abonnements')).length, 0);
  } finally { s.restaurer(); await srv.close(); }
});

test('webhook : une notification signée déclenche la revérification auprès de SasPay (le contenu n\'est jamais cru)', async () => {
  const srv = await startServer();
  const etat = baseSimulee({ paiement: { reference_session: 'cs_1' } });
  const ancien = getHandler();
  setHandler(async (sql, params) => {
    if (sql.includes('FROM plateforme_parametres')) return { rows: [
      { cle: 'saspay_api_key', valeur: settings.encrypt('sk_test_CLE_DE_TEST_123') },
      { cle: 'saspay_webhook_secret', valeur: settings.encrypt('whsec_WEBHOOK_123') },
    ] };
    if (sql.includes("FROM paiements WHERE id = $1 AND agregateur = 'saspay'")) return { rows: [{ id: params[0] }] };
    return ancien(sql, params);
  });
  settings.invalidate();
  const s = simulerSasPay((v) => {
    if (v.url.endsWith('/status/')) return ok({ status: 'COMPLETED', transaction: { id: 'pay_9' } });
    if (v.url.endsWith('/payments/pay_9/verify/')) return ok({ id: 'pay_9', status: 'SUCCESS', currency: 'XOF', net_amount: '5000.00' });
    return ko(404, { message: 'inconnu' });
  });
  try {
    // le corps AFFIRME un montant de 1 et un autre paiement : sans effet, seule l'API SasPay fait foi
    const corps = JSON.stringify({ event: 'payment.succeeded', data: { id: 'faux_id', amount: '1', metadata: { paiement_id: '21' } } });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = crypto.createHmac('sha256', 'whsec_WEBHOOK_123').update(`${ts}.${corps}`).digest('hex');
    const r = await fetch(`${srv.base}/api/webhooks/saspay`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Webhook-Timestamp': ts, 'X-Webhook-Signature': sig }, body: corps });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { recu: true, traites: 1 });
    assert.equal(etat.paiement.statut, 'reussi');
    assert.equal(etat.reference, 'pay_9');
    assert.ok(!s.vus.some((v) => v.url.includes('faux_id')));
  } finally { s.restaurer(); settings.invalidate(); await srv.close(); }
});
