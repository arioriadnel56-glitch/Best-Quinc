'use strict';
const db = require('../lib/db');
const { env } = require('../lib/env');
const { HttpError, str, int } = require('../lib/http');
const { auth, role, activeSubscription } = require('../lib/auth');
const { limit } = require('../lib/ratelimit');
const payments = require('../payments');
const saspay = require('../payments/saspay');
const settings = require('../lib/settings');
const realtime = require('../lib/realtime');

// Interroge l'agrégateur sur CE paiement, puis active (ou prolonge) l'abonnement s'il est confirmé.
// Idempotent : un paiement déjà confirmé n'ajoute pas une seconde période.
// Renvoie { deja_confirme } ou { en_attente: true } si le client n'a pas (encore) payé sur la page de l'agrégateur.
async function finaliser({ paiementId, entrepriseId }) {
  const { rows } = await db.query(
    `SELECT id, entreprise_id, agregateur, montant, statut, plan, jours, reference_session FROM paiements
      WHERE id = $1${entrepriseId ? ' AND entreprise_id = $2' : ''}`,
    entrepriseId ? [paiementId, entrepriseId] : [paiementId],
  );
  const p = rows[0];
  if (!p) throw new HttpError(404, 'Paiement introuvable.');
  if (p.statut === 'reussi') return { deja_confirme: true };

  const found = await payments.get(p.agregateur, true);
  if (!found) throw new HttpError(400, "Cet agrégateur n'est pas disponible.");
  // La confirmation part de NOTRE ligne de paiement (session créée par le serveur) : le navigateur ne fournit aucune référence,
  // personne ne peut donc présenter la transaction d'un autre client pour obtenir un abonnement gratuit.
  const v = await found.provider.verifierPaiement(found.cfg, p);
  if (v.attente) return { deja_confirme: false, en_attente: true };
  if (!v.ok) {
    if (v.echec) throw new HttpError(400, 'Le paiement a échoué. Vous pouvez réessayer.', { code: 'PAIEMENT_NON_CONFIRME' });
    return { deja_confirme: false, en_attente: true };
  }
  if (!(v.montant >= p.montant)) throw new HttpError(400, 'Le montant payé est inférieur au prix de l\'abonnement.');

  try {
    await db.tx(async (q) => {
      const cur = await q('SELECT statut FROM paiements WHERE id = $1 FOR UPDATE', [p.id]);
      if (cur.rows[0].statut === 'reussi') return;
      const ab = await q(
        `INSERT INTO abonnements (entreprise_id, montant, statut, date_debut, date_fin)
         SELECT $1::int, $2::int, 'actif', d.debut, d.debut + $3::int
           FROM (SELECT GREATEST(CURRENT_DATE, COALESCE(MAX(date_fin), CURRENT_DATE)) AS debut
                   FROM abonnements WHERE entreprise_id = $1::int AND statut = 'actif') d
         RETURNING id`,
        [p.entreprise_id, p.montant, p.jours || found.cfg.jours],
      );
      await q(
        `UPDATE paiements SET statut = 'reussi', reference_transaction = $1, abonnement_id = $2, confirme_le = now()
          WHERE id = $3`,
        [v.reference, ab.rows[0].id, p.id],
      );
    });
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'Cette transaction a déjà été utilisée.');
    throw err;
  }
  realtime.publier(p.entreprise_id, 'abonnement.change');
  realtime.publierAdmins('paiement.reussi', { entreprise_id: p.entreprise_id, montant: p.montant });
  return { deja_confirme: false };
}

// Adresse de retour après le paiement : celle de l'application qui a lancé le paiement, à condition qu'elle appartienne à ce déploiement
// (PUBLIC_URL, frontends déclarés dans FRONTEND_ORIGIN, ou l'hôte qui a reçu la requête).
function adresseRetour(ctx, brut, paiementId) {
  let u;
  try { u = new URL(String(brut || '')); } catch { throw new HttpError(400, 'Adresse de retour invalide.'); }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, 'Adresse de retour invalide.');
  const hotes = new Set(env.frontendOrigins.map((o) => new URL(o).host));
  if (env.publicUrl) { try { hotes.add(new URL(env.publicUrl).host); } catch { /* ignoré */ } }
  if (ctx.req.headers.host) hotes.add(String(ctx.req.headers.host));
  if (!hotes.has(u.host)) throw new HttpError(400, 'Adresse de retour non autorisée.');
  return `${u.origin}${u.pathname}?paiement=${paiementId}#/abonnement`;
}

// Filet de sécurité : les paiements récents de l'entreprise restés « non finalisés » sont revérifiés auprès de l'agrégateur
// (navigateur fermé avant le retour, webhook non reçu). Meilleur effort : une erreur ici ne casse jamais la page.
async function rattraper(entrepriseId) {
  try {
    const { rows } = await db.query(
      `SELECT id FROM paiements WHERE entreprise_id = $1 AND statut = 'en_attente' AND reference_session IS NOT NULL
          AND cree_le > now() - interval '3 days' ORDER BY id DESC LIMIT 3`,
      [entrepriseId],
    );
    for (const r of rows) await finaliser({ paiementId: r.id, entrepriseId }).catch(() => {});
  } catch (e) {
    console.error('Rattrapage des paiements impossible :', e.message);
  }
}

module.exports = function register(router) {
  router.get('/api/config', async () => {
    const { cfg, list } = await payments.enabled();
    return {
      prix: cfg.prix,
      jours: cfg.jours,
      plans: Object.values(cfg.plans),
      essai_jours: cfg.essaiJours,
      agregateurs: list.map((p) => ({ id: p.id, label: p.label, config: p.publicConfig(cfg) })),
    };
  });

  router.get('/api/abonnement', auth, async (ctx) => {
    await rattraper(ctx.user.entreprise_id);
    const cfg = await settings.snapshot();
    const actif = await activeSubscription(ctx.user.entreprise_id);
    const { rows } = await db.query(
      `SELECT id, agregateur, montant, statut, plan, to_char(cree_le, 'YYYY-MM-DD HH24:MI') AS cree_le
         FROM paiements WHERE entreprise_id = $1 ORDER BY id DESC LIMIT 20`,
      [ctx.user.entreprise_id],
    );
    return { actif, prix: cfg.prix, jours: cfg.jours, plans: Object.values(cfg.plans), paiements: rows };
  });

  // Crée le paiement, puis la session de paiement hébergée chez l'agrégateur ; le navigateur est ensuite redirigé vers `checkout_url`.
  router.post('/api/abonnement/initier', auth, role('proprietaire'), async (ctx) => {
    await limit(`initier:${ctx.user.entreprise_id}`, 20, 3600 * 1000);
    const id = str(ctx.body.agregateur, 'agrégateur', { max: 20 });
    const found = await payments.get(id);
    if (!found) throw new HttpError(400, "Ce moyen de paiement n'est pas disponible.");
    // Formule choisie : mensuelle (défaut) ou annuelle. Prix et durée viennent du serveur, jamais du navigateur.
    const planId = ctx.body.plan === undefined ? 'mensuel' : String(ctx.body.plan);
    const plan = found.cfg.plans[planId];
    if (!plan) throw new HttpError(400, "Formule d'abonnement inconnue.");
    const { rows } = await db.query(
      `INSERT INTO paiements (entreprise_id, agregateur, montant, plan, jours) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [ctx.user.entreprise_id, found.provider.id, plan.prix, plan.id, plan.jours],
    );
    const paiement = { id: rows[0].id, entreprise_id: ctx.user.entreprise_id, montant: plan.prix };
    let session;
    try {
      const retour = adresseRetour(ctx, ctx.body.retour, paiement.id);
      session = await found.provider.creerSession(found.cfg, {
        paiement,
        libelle: `Abonnement Best-Quinca ${plan.label.toLowerCase()} (${plan.jours} jours)`,
        retour,
        client: { email: ctx.user.email, nom: ctx.user.nom_complet },
      });
    } catch (err) {
      // Pas de session : le paiement n'ira nulle part, on le ferme pour ne pas laisser de ligne « non finalisée » trompeuse
      await db.query("UPDATE paiements SET statut = 'echoue' WHERE id = $1", [paiement.id]);
      throw err;
    }
    await db.query('UPDATE paiements SET reference_session = $1 WHERE id = $2', [session.id, paiement.id]);
    ctx.status = 201;
    return { paiement_id: paiement.id, montant: plan.prix, plan: plan.id, jours: plan.jours, agregateur: found.provider.id, checkout_url: session.url };
  });

  // Appelé au retour de la page de paiement. Le navigateur ne donne que l'identifiant de NOTRE paiement : tout le reste vient de l'agrégateur.
  router.post('/api/abonnement/confirmer', auth, role('proprietaire'), async (ctx) => {
    const paiementId = int(ctx.body.paiement_id, 'paiement', { min: 1 });
    await limit(`confirmer:${ctx.user.entreprise_id}`, 60, 3600 * 1000);
    const r = await finaliser({ paiementId, entrepriseId: ctx.user.entreprise_id });
    if (r.en_attente) ctx.status = 202;
    return { en_attente: Boolean(r.en_attente), abonnement: await activeSubscription(ctx.user.entreprise_id) };
  });

  // Notification serveur-à-serveur de SasPay : filet de sécurité si le navigateur est fermé avant le retour.
  // La signature prouve l'origine ; le contenu, lui, n'est jamais cru : seule la réponse de l'API SasPay, interrogée avec la clé secrète, fait foi.
  router.post('/api/webhooks/saspay', async (ctx) => {
    await limit(`webhook:${ctx.ip}`, 120, 60 * 1000);
    const cfg = await settings.snapshot();
    if (!cfg.saspay.webhookSecret) throw new HttpError(503, 'Webhook SasPay non configuré.');
    // Corps brut tel que reçu ; si l'hébergeur ne l'a livré qu'analysé, on le reconstruit (JSON compact)
    const corps = ctx.req.rawBody ? ctx.req.rawBody.toString('utf8') : JSON.stringify(ctx.body || {});
    const sig = saspay.verifierSignature(cfg.saspay.webhookSecret, {
      signature: ctx.req.headers['x-webhook-signature'],
      horodatage: ctx.req.headers['x-webhook-timestamp'],
      corps,
    });
    if (!sig.ok) {
      if (sig.raison === 'horodatage_perime' || sig.raison === 'horodatage_invalide' || sig.raison === 'en_tetes_manquants') throw new HttpError(400, 'Requête périmée ou incomplète.');
      throw new HttpError(401, 'Signature invalide.');
    }

    // Paiement visé : celui que nous avons mis dans les métadonnées de la session ; à défaut, tous les paiements SasPay récents en attente.
    const data = (ctx.body && ctx.body.data) || {};
    const meta = (data.metadata && typeof data.metadata === 'object') ? data.metadata : {};
    const vise = Number.parseInt(meta.paiement_id, 10);
    const { rows } = Number.isInteger(vise)
      ? await db.query("SELECT id FROM paiements WHERE id = $1 AND agregateur = 'saspay' AND statut = 'en_attente'", [vise])
      : await db.query(
        `SELECT id FROM paiements WHERE agregateur = 'saspay' AND statut = 'en_attente' AND reference_session IS NOT NULL
            AND cree_le > now() - interval '3 days' ORDER BY id DESC LIMIT 20`,
      );
    let traites = 0;
    for (const r of rows) {
      try {
        const res = await finaliser({ paiementId: r.id, entrepriseId: null });
        if (!res.en_attente) traites += 1;
      } catch (err) {
        if (!(err instanceof HttpError && err.status < 500)) throw err;
      }
    }
    return { recu: true, traites };
  });
};

module.exports.finaliser = finaliser;
