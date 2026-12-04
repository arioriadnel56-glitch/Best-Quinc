# Livraison — SasPay, unique agrégateur de paiement

## Ce qui change
- **KkiaPay, FedaPay et CinetPay sont retirés** (code, clés, webhooks, widgets, CSP). Tout paiement passe par **SasPay** (https://docs.saspay.me).
- **Parcours** : *Payer* → le serveur crée une session SasPay (`POST /checkout-sessions/`, XOF, frais à la charge du payeur) → le navigateur est redirigé vers la page de paiement SasPay → retour sur `/app/<espace>/?paiement=<id>#/abonnement` → le serveur retrouve la session, le paiement rattaché et le vérifie (`GET /payments/{id}/verify/`) → abonnement activé.
- **Sécurité** : le navigateur ne fournit plus aucune référence de transaction (impossible de présenter le paiement d'un autre client) ; le montant **net** reçu doit couvrir le prix ; un paiement SasPay ne sert qu'une fois (index unique) ; clé API chiffrée en base ; le prix et la durée viennent du serveur ; l'adresse de retour est contrôlée.
- **Webhook** `/api/webhooks/saspay` : signature HMAC-SHA256 de `horodatage.corps` (tolérance 5 minutes) ; le contenu n'est jamais cru, l'état du paiement est toujours redemandé à l'API. Filet de secours : les paiements « non finalisés » (3 jours) sont aussi revérifiés à l'ouverture de la page Abonnement.
- **CSP plus stricte** : plus aucun script ni cadre tiers (`script-src 'self'`, `frame-src 'none'`).
- **Super admin → Paramètres** : une seule carte *Paiement SasPay* (clé API + secret du webhook). L'environnement se déduit de la clé : `sk_test_…` = sandbox, `sk_live_…` = production.

## Base de données
- `server/schema.sql` (appliqué automatiquement) : nouvelle colonne `paiements.reference_session`, agrégateur `saspay`, anciens agrégateurs retirés de `payment_providers`.
- `supabase/04-saspay.sql` : même migration pour une base gérée à la main (rejouable), plus nettoyage des anciennes clés.
- `base-de-donnees/` : script complet de la base (43 tables) et script de migration.
- Les paiements passés (KkiaPay/FedaPay) restent dans `paiements` : comptabilité, factures et historique intacts.

## Variables d'environnement (facultatives, les valeurs de `/admin` priment)
`SASPAY_API_KEY`, `SASPAY_WEBHOOK_SECRET`. Supprimez les anciennes `KKIAPAY_*`, `FEDAPAY_*`, `CINETPAY_*`.

## À vérifier avant la mise en production
1. Paiement de test complet avec une clé `sk_test_…` : `node scripts/verifier-saspay.js <identifiant-du-paiement>` affiche le statut et le montant net.
2. Créer le webhook dans SasPay et coller son secret dans Paramètres.
3. Les noms exacts de certains champs de réponse SasPay (paiement rattaché à la session, montant net) ont été déduits de la documentation et de spécifications publiques ; le code lit plusieurs variantes et refuse tout paiement dont le montant n'est pas lisible. Le test en sandbox le confirmera.
