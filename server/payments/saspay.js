'use strict';
const crypto = require('node:crypto');
const { HttpError } = require('../lib/http');

// SasPay (https://docs.saspay.me) : API REST unique pour encaisser en Mobile Money et par carte.
// Deux environnements distincts, déduits de la clé : sk_live_… = production, sk_test_… = sandbox (aucune transaction réelle).
const LIVE = 'https://api.saspay.me/api/v1';
const SANDBOX = 'https://sandbox-api.saspay.me/api/v1';
const base = (cfg) => (cfg.saspay.sandbox ? SANDBOX : LIVE);

// Seules les pages de paiement hébergées par SasPay sont acceptées comme destination de redirection
const URL_PAIEMENT = /^https:\/\/([a-z0-9-]+\.)*saspay\.me(\/|$)/i;
const TOLERANCE_SECONDES = 300;

const majuscules = (v) => String(v === undefined || v === null ? '' : v).trim().toUpperCase();
const premierNombre = (...valeurs) => {
  for (const v of valeurs) {
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return NaN;
};
// Le champ « transaction » d'une session peut être l'identifiant du paiement ou l'objet paiement
const identifiantDe = (t) => {
  if (t === undefined || t === null || t === '') return '';
  if (typeof t === 'object') return String(t.id || t.payment_id || '');
  return String(t);
};

// Message lisible à partir de l'enveloppe d'erreur SasPay : { error: { message, code } } ou { error: { champ: ["message"] } }
function messageErreur(json) {
  const e = json && json.error;
  if (!e) return '';
  if (typeof e === 'string') return e;
  if (typeof e.message === 'string') return e.message;
  return Object.entries(e).map(([champ, m]) => `${champ} : ${[].concat(m).join(' ')}`).join(' ; ');
}

async function appel(cfg, methode, chemin, { corps, idempotence } = {}) {
  if (!cfg.saspay.apiKey) throw new HttpError(503, "SasPay n'est pas configuré. Renseignez la clé API dans l'espace super admin.");
  let res;
  try {
    res = await fetch(`${base(cfg)}${chemin}`, {
      method: methode,
      headers: {
        Authorization: `Bearer ${cfg.saspay.apiKey}`,
        Accept: 'application/json',
        ...(corps ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotence ? { 'Idempotency-Key': idempotence } : {}),
      },
      body: corps ? JSON.stringify(corps) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new HttpError(502, 'SasPay ne répond pas. Réessayez dans un instant.');
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) {
    const detail = messageErreur(json);
    console.error(`SasPay a répondu ${res.status} à ${methode} ${chemin} : ${detail || 'sans détail'}`);
    const err = new HttpError(
      502,
      res.status === 401
        ? 'Clé API SasPay refusée. Contrôlez la clé dans l\'espace super admin.'
        : `SasPay a refusé la demande (code ${res.status})${detail ? ` : ${detail}` : '.'}`,
    );
    err.saspay = { status: res.status, code: json && json.error && json.error.code };
    throw err;
  }
  // Enveloppe { success, data, code } ; on tolère une réponse déjà « à plat »
  return json && Object.prototype.hasOwnProperty.call(json, 'data') ? json.data : json;
}

module.exports = {
  id: 'saspay',
  label: 'SasPay (Mobile Money, carte)',

  enabled(cfg) {
    return Boolean(cfg.saspay && cfg.saspay.apiKey);
  },

  // Aucune clé ne part vers le navigateur : tout passe par le serveur, le client est seulement redirigé vers la page SasPay
  publicConfig(cfg) {
    return { sandbox: cfg.saspay.sandbox };
  },

  // Crée la session de paiement hébergée. Les frais SasPay sont à la charge du payeur (ADD_ON) : l'abonnement est encaissé à son prix plein.
  async creerSession(cfg, { paiement, libelle, retour, client }) {
    const data = await appel(cfg, 'POST', '/checkout-sessions/', {
      corps: {
        amount: Number(paiement.montant).toFixed(2),
        currency: 'XOF',
        description: String(libelle || 'Abonnement Best-Quinca').slice(0, 200),
        return_url: retour,
        ...(client && client.email ? { customer_email: client.email } : {}),
        ...(client && client.nom ? { customer_name: String(client.nom).slice(0, 120) } : {}),
        metadata: { paiement_id: String(paiement.id), entreprise_id: String(paiement.entreprise_id) },
        fee_charge_mode: 'ADD_ON',
      },
    });
    const id = data && data.id ? String(data.id) : '';
    const url = data && data.checkout_url ? String(data.checkout_url) : '';
    if (!id || !URL_PAIEMENT.test(url)) {
      console.error('SasPay : réponse de création de session inattendue.');
      throw new HttpError(502, 'SasPay n\'a pas renvoyé de page de paiement valide. Réessayez dans un instant.');
    }
    return { id, url };
  },

  // Identifiant du paiement rattaché à la session, une fois le client passé par la page SasPay
  async transactionDeSession(cfg, sessionId) {
    const id = encodeURIComponent(String(sessionId));
    const etat = await appel(cfg, 'GET', `/checkout-sessions/${id}/status/`);
    let transactionId = identifiantDe(etat && etat.transaction);
    let statut = majuscules(etat && etat.status);
    if (!transactionId) {
      // Le détail de la session porte aussi le paiement ; une erreur ici signifie simplement « pas encore payé »
      try {
        const detail = await appel(cfg, 'GET', `/checkout-sessions/${id}/`);
        transactionId = identifiantDe(detail && detail.transaction);
        statut = statut || majuscules(detail && detail.status);
      } catch { /* session pas encore payée */ }
    }
    return { transactionId, statut };
  },

  // Vérifie côté serveur qu'un paiement a réussi (ne jamais faire confiance au navigateur ni au contenu d'un webhook)
  async verify(cfg, paiementSasPayId) {
    const d = await appel(cfg, 'GET', `/payments/${encodeURIComponent(String(paiementSasPayId))}/verify/`);
    const statut = majuscules(d && d.status);
    const devise = majuscules(d && d.currency);
    const amounts = (d && d.amounts) || {};
    return {
      ok: statut === 'SUCCESS' && (!devise || devise === 'XOF'),
      echec: statut === 'FAILED',
      // Montant NET reçu par la plateforme (frais SasPay exclus), seule base de comptabilité fiable
      montant: premierNombre(d && d.net_amount, amounts.net_amount, amounts.net, d && d.amount),
      reference: String((d && d.id) || paiementSasPayId),
      brut: d,
    };
  },

  // Point d'entrée de la confirmation : à partir de NOTRE ligne de paiement, retrouve la session puis vérifie le paiement.
  // `attente` = le client n'a pas (encore) payé sur la page SasPay.
  async verifierPaiement(cfg, paiement) {
    if (!paiement.reference_session) return { ok: false, attente: true };
    const { transactionId } = await this.transactionDeSession(cfg, paiement.reference_session);
    if (!transactionId) return { ok: false, attente: true };
    return this.verify(cfg, transactionId);
  },

  // Webhook SasPay : en-têtes X-Webhook-Signature (HMAC-SHA256 hexadécimal) et X-Webhook-Timestamp ;
  // le message signé est « {horodatage}.{corps brut} » ; tolérance de 5 minutes ; comparaison en temps constant.
  verifierSignature(secret, { signature, horodatage, corps, maintenant = Date.now() }) {
    if (!secret) return { ok: false, raison: 'non_configure' };
    const brut = String(horodatage || '').trim();
    if (!brut || !signature) return { ok: false, raison: 'en_tetes_manquants' };
    let ms = /^\d+(\.\d+)?$/.test(brut) ? Number(brut) : Date.parse(brut);
    if (!Number.isFinite(ms)) return { ok: false, raison: 'horodatage_invalide' };
    if (/^\d+(\.\d+)?$/.test(brut) && ms < 1e12) ms *= 1000; // secondes → millisecondes
    if (Math.abs(maintenant - ms) > TOLERANCE_SECONDES * 1000) return { ok: false, raison: 'horodatage_perime' };
    const attendu = crypto.createHmac('sha256', secret).update(`${brut}.${corps}`).digest('hex');
    const recu = String(signature).trim().replace(/^sha256=/i, '').toLowerCase();
    const a = Buffer.from(attendu);
    const b = Buffer.from(recu);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, raison: 'signature_invalide' };
    return { ok: true };
  },
};
