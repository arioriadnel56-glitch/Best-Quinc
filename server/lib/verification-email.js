'use strict';
// Confirmation de l'adresse e-mail : code à 6 chiffres, valable 15 minutes, 5 essais, nouvel envoi au plus toutes les 60 secondes.
const crypto = require('node:crypto');
const db = require('./db');
const { env } = require('./env');
const notifier = require('./notifier');
const { HttpError } = require('./http');

const VALIDITE_MIN = 15;
const ESSAIS_MAX = 5;
const DELAI_RENVOI_S = 60;
const ENVOIS_MAX_PAR_HEURE = 5;
// Un espace dont personne n'a confirmé l'adresse est supprimé après ce délai (libère l'identifiant de l'espace)
const PURGE_HEURES = 24;

const actif = () => env.verificationEmail;
const code6 = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
// Empreinte liée au compte et au secret du serveur : la base seule ne permet pas de retrouver le code
const empreinte = (userId, code) => crypto.createHmac('sha256', env.jwtSecret).update(`bq-mail:${userId}:${String(code).replace(/\D/g, '')}`).digest('hex');

// Crée un code (les précédents deviennent inutilisables) ; `q` = fonction de requête (transaction ou non). Renvoie le code en clair.
async function creerCode(q, userId) {
  const recents = await q(
    `SELECT COUNT(*)::int AS n,
            COALESCE(EXTRACT(EPOCH FROM (now() - MAX(cree_le)))::int, 9999) AS depuis_s
       FROM verifications_email WHERE utilisateur_id = $1 AND cree_le > now() - interval '1 hour'`, [userId]);
  const r = (recents.rows && recents.rows[0]) || { n: 0, depuis_s: 9999 };
  if (r.depuis_s < DELAI_RENVOI_S) throw new HttpError(429, `Patientez ${DELAI_RENVOI_S - r.depuis_s} seconde(s) avant de demander un nouveau code.`);
  if (r.n >= ENVOIS_MAX_PAR_HEURE) throw new HttpError(429, 'Trop de codes demandés. Réessayez dans une heure.');
  const code = code6();
  await q('DELETE FROM verifications_email WHERE utilisateur_id = $1', [userId]);
  await q(
    `INSERT INTO verifications_email (utilisateur_id, code_hash, expire_le) VALUES ($1, $2, now() + make_interval(mins => $3::int))`,
    [userId, empreinte(userId, code), VALIDITE_MIN]);
  return code;
}

async function envoyerCode({ a, nom, code }) {
  return notifier.envoyerEmail({
    a,
    sujet: `Votre code de confirmation Best-Quinca : ${code}`,
    texte: `Bonjour ${nom},\n\nVotre code de confirmation Best-Quinca est : ${code}\n\nIl est valable ${VALIDITE_MIN} minutes. Saisissez-le dans la page de création de votre espace pour confirmer votre adresse e-mail.\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez simplement ce message : aucun espace ne sera activé.\n\nL'équipe Best-Quinca`,
  });
}

// Vérifie le code saisi. L'essai est compté AVANT la comparaison, en une seule requête atomique : des appels simultanés
// ne peuvent pas dépasser le plafond d'essais, et le compteur survit à un refus (rien n'est annulé). Hors transaction.
async function verifierCode(q, userId, saisi) {
  const refus = () => new HttpError(400, 'Code incorrect ou expiré. Vérifiez votre e-mail ou demandez un nouveau code.');
  const { rows } = await q(
    'UPDATE verifications_email SET tentatives = tentatives + 1 WHERE utilisateur_id = $1 AND expire_le > now() AND tentatives < $2 RETURNING code_hash',
    [userId, ESSAIS_MAX]);
  if (!rows[0]) throw refus();
  const attendu = Buffer.from(rows[0].code_hash, 'hex');
  const fourni = Buffer.from(empreinte(userId, saisi), 'hex');
  if (attendu.length !== fourni.length || !crypto.timingSafeEqual(attendu, fourni)) throw refus();
  await q('DELETE FROM verifications_email WHERE utilisateur_id = $1', [userId]);
}

// Espaces créés mais jamais confirmés : suppression (en cascade). `slug` : ne vise que cet identifiant, avec un délai plus court.
async function purgerNonConfirmes(q, { slug = null } = {}) {
  const delai = slug ? 'interval \'30 minutes\'' : `make_interval(hours => ${PURGE_HEURES})`;
  const params = slug ? [slug] : [];
  await q(
    `DELETE FROM entreprises e
      WHERE e.cree_le < now() - ${delai}
        ${slug ? 'AND e.slug = $1' : ''}
        AND EXISTS (SELECT 1 FROM utilisateurs u WHERE u.entreprise_id = e.id)
        AND NOT EXISTS (SELECT 1 FROM utilisateurs u WHERE u.entreprise_id = e.id AND u.email_verifie_le IS NOT NULL)`,
    params);
}

module.exports = { actif, creerCode, envoyerCode, verifierCode, purgerNonConfirmes, empreinte, VALIDITE_MIN, ESSAIS_MAX, PURGE_HEURES };
