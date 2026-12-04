-- Best-Quinca — SasPay devient l'unique agrégateur de paiement
-- À coller dans Supabase : SQL Editor > New query > Run.  Peut être rejoué sans risque.
-- (L'application applique déjà ce bloc toute seule au premier appel quand AUTO_MIGRATE=true ;
--  ce fichier sert si vous gérez la base à la main, ou pour vérifier.)
-- Prérequis : les tables « paiements » et « payment_providers » existent déjà.

-- 1) Identifiant de la session de paiement hébergée chez SasPay : lie chaque paiement à la session créée par le serveur
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS reference_session VARCHAR(120);
CREATE INDEX IF NOT EXISTS paiements_session_idx ON paiements (reference_session) WHERE reference_session IS NOT NULL;

-- 2) SasPay, seul agrégateur actif
INSERT INTO payment_providers (code, libelle, actif) VALUES ('saspay', 'SasPay', true)
ON CONFLICT (code) DO NOTHING;

-- 3) Anciens agrégateurs retirés. Leurs paiements passés restent dans « paiements » (comptabilité, factures, historique).
DELETE FROM payment_providers WHERE code IN ('kkiapay', 'fedapay', 'cinetpay');

-- 4) Anciens paiements jamais finalisés chez un ancien agrégateur : fermés (ils ne pourront plus être confirmés)
UPDATE paiements SET statut = 'echoue'
 WHERE statut = 'en_attente' AND agregateur IN ('kkiapay', 'fedapay', 'cinetpay');

-- 5) Anciennes clés enregistrées dans les paramètres de la plateforme : supprimées (inutiles et sensibles)
DELETE FROM plateforme_parametres WHERE cle LIKE 'kkiapay\_%' OR cle LIKE 'fedapay\_%' OR cle LIKE 'cinetpay\_%';
