-- Best-Quinca — base de données PostgreSQL (Supabase / Neon / Render), 43 tables
-- À coller dans Supabase : SQL Editor > New query > Run. Rejouable sans risque (CREATE ... IF NOT EXISTS).
-- Ce script est identique à celui que l'application applique toute seule au démarrage (AUTO_MIGRATE=true).
-- Paiements : SasPay est l'unique agrégateur (table payment_providers, colonne paiements.reference_session).

-- Best-Quinca — schéma PostgreSQL (idempotent : peut être rejoué sans risque)

CREATE TABLE IF NOT EXISTS entreprises (
  id          SERIAL PRIMARY KEY,
  nom         VARCHAR(150) NOT NULL,
  slug        VARCHAR(60)  NOT NULL UNIQUE,
  adresse     VARCHAR(255),
  telephone   VARCHAR(30),
  email       VARCHAR(150),
  statut      VARCHAR(20)  NOT NULL DEFAULT 'actif',
  cree_le     TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Paramètres de la PWA propre à chaque entreprise (nom installé, couleur)
CREATE TABLE IF NOT EXISTS pwa_configs (
  entreprise_id INT PRIMARY KEY REFERENCES entreprises(id) ON DELETE CASCADE,
  nom_app       VARCHAR(100) NOT NULL,
  couleur       VARCHAR(7)   NOT NULL DEFAULT '#3E5C76',
  modifie_le    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS utilisateurs (
  id                SERIAL PRIMARY KEY,
  entreprise_id     INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  nom_complet       VARCHAR(150) NOT NULL,
  email             VARCHAR(150) NOT NULL,
  mot_de_passe_hash VARCHAR(255) NOT NULL,
  role              VARCHAR(20)  NOT NULL CHECK (role IN ('proprietaire', 'secretaire')),
  actif             BOOLEAN      NOT NULL DEFAULT true,
  cree_le           TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (entreprise_id, email)
);

-- Abonnement unique : une ligne par période payée (ou d'essai)
CREATE TABLE IF NOT EXISTS abonnements (
  id            SERIAL PRIMARY KEY,
  entreprise_id INT  NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  montant       INT  NOT NULL DEFAULT 0,
  statut        VARCHAR(20) NOT NULL DEFAULT 'actif',
  date_debut    DATE NOT NULL,
  date_fin      DATE NOT NULL,
  cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS abonnements_entreprise_idx ON abonnements (entreprise_id, date_fin);

CREATE TABLE IF NOT EXISTS paiements (
  id                    SERIAL PRIMARY KEY,
  entreprise_id         INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  abonnement_id         INT REFERENCES abonnements(id) ON DELETE SET NULL,
  agregateur            VARCHAR(20) NOT NULL,
  reference_transaction VARCHAR(120),
  montant               INT NOT NULL,
  statut                VARCHAR(20) NOT NULL DEFAULT 'en_attente' CHECK (statut IN ('en_attente', 'reussi', 'echoue')),
  cree_le               TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirme_le           TIMESTAMPTZ
);
-- Une transaction d'agrégateur ne peut servir qu'une seule fois
CREATE UNIQUE INDEX IF NOT EXISTS paiements_reference_uniq
  ON paiements (agregateur, reference_transaction) WHERE reference_transaction IS NOT NULL;

CREATE TABLE IF NOT EXISTS categories (
  id            SERIAL PRIMARY KEY,
  entreprise_id INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  nom           VARCHAR(100) NOT NULL,
  UNIQUE (entreprise_id, nom)
);

CREATE TABLE IF NOT EXISTS produits (
  id             SERIAL PRIMARY KEY,
  entreprise_id  INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  categorie_id   INT REFERENCES categories(id) ON DELETE SET NULL,
  nom            VARCHAR(150) NOT NULL,
  reference      VARCHAR(50),
  prix_achat     INT NOT NULL DEFAULT 0 CHECK (prix_achat >= 0),
  prix_vente     INT NOT NULL CHECK (prix_vente >= 0),
  quantite_stock INT NOT NULL DEFAULT 0 CHECK (quantite_stock >= 0),
  seuil_alerte   INT NOT NULL DEFAULT 5 CHECK (seuil_alerte >= 0),
  unite          VARCHAR(20) NOT NULL DEFAULT 'pièce',
  actif          BOOLEAN NOT NULL DEFAULT true,
  cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS produits_reference_uniq ON produits (entreprise_id, reference) WHERE reference IS NOT NULL;
CREATE INDEX IF NOT EXISTS produits_entreprise_idx ON produits (entreprise_id, actif);

-- quantite = variation signée (+ entrée, - sortie)
CREATE TABLE IF NOT EXISTS mouvements_stock (
  id             SERIAL PRIMARY KEY,
  entreprise_id  INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  produit_id     INT NOT NULL REFERENCES produits(id) ON DELETE CASCADE,
  type           VARCHAR(20) NOT NULL CHECK (type IN ('entree', 'sortie', 'ajustement', 'vente')),
  quantite       INT NOT NULL,
  motif          VARCHAR(255),
  utilisateur_id INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mouvements_entreprise_idx ON mouvements_stock (entreprise_id, cree_le DESC);

CREATE TABLE IF NOT EXISTS ventes (
  id               SERIAL PRIMARY KEY,
  entreprise_id    INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  numero           INT NOT NULL,
  utilisateur_id   INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  client_nom       VARCHAR(150),
  client_telephone VARCHAR(30),
  total            INT NOT NULL CHECK (total >= 0),
  mode_paiement    VARCHAR(20) NOT NULL DEFAULT 'especes' CHECK (mode_paiement IN ('especes', 'mobile_money', 'autre')),
  cree_le          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entreprise_id, numero)
);
CREATE INDEX IF NOT EXISTS ventes_entreprise_idx ON ventes (entreprise_id, cree_le DESC);

CREATE TABLE IF NOT EXISTS lignes_vente (
  id            SERIAL PRIMARY KEY,
  vente_id      INT NOT NULL REFERENCES ventes(id) ON DELETE CASCADE,
  produit_id    INT REFERENCES produits(id) ON DELETE SET NULL,
  nom_produit   VARCHAR(150) NOT NULL,
  quantite      INT NOT NULL CHECK (quantite > 0),
  prix_unitaire INT NOT NULL CHECK (prix_unitaire >= 0),
  sous_total    INT NOT NULL CHECK (sous_total >= 0)
);
CREATE INDEX IF NOT EXISTS lignes_vente_vente_idx ON lignes_vente (vente_id);

-- ---------------------------------------------------------------
-- Espace super admin
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admins_plateforme (
  id                SERIAL PRIMARY KEY,
  nom_complet       VARCHAR(150) NOT NULL,
  email             VARCHAR(150) NOT NULL UNIQUE,
  mot_de_passe_hash VARCHAR(255) NOT NULL,
  actif             BOOLEAN NOT NULL DEFAULT true,
  cree_le           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Paramètres de la plateforme (clés API chiffrées, prix de l'abonnement...)
CREATE TABLE IF NOT EXISTS plateforme_parametres (
  cle        VARCHAR(60) PRIMARY KEY,
  valeur     TEXT NOT NULL,
  modifie_le TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------
-- Récupération de mot de passe
-- ---------------------------------------------------------------
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS code_recuperation_hash VARCHAR(100);
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS mdp_modifie_le TIMESTAMPTZ;
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS mdp_temporaire BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------
-- Profil de l'entreprise, logo et factures partageables
-- ---------------------------------------------------------------
ALTER TABLE entreprises ADD COLUMN IF NOT EXISTS ville VARCHAR(100);
ALTER TABLE entreprises ADD COLUMN IF NOT EXISTS ifu VARCHAR(30);
ALTER TABLE entreprises ADD COLUMN IF NOT EXISTS rccm VARCHAR(40);
ALTER TABLE entreprises ADD COLUMN IF NOT EXISTS site_web VARCHAR(120);
ALTER TABLE entreprises ADD COLUMN IF NOT EXISTS pied_facture VARCHAR(300);
ALTER TABLE entreprises ADD COLUMN IF NOT EXISTS pays_indicatif VARCHAR(4) NOT NULL DEFAULT '229';

-- Logo (affichage) et icône carrée de l'application installée
CREATE TABLE IF NOT EXISTS entreprise_images (
  entreprise_id INT PRIMARY KEY REFERENCES entreprises(id) ON DELETE CASCADE,
  logo          BYTEA NOT NULL,
  logo_type     VARCHAR(20) NOT NULL,
  icone         BYTEA NOT NULL,
  modifie_le    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Image de la facture d'une vente, consultable par le client via un lien secret
CREATE TABLE IF NOT EXISTS factures_images (
  vente_id      INT PRIMARY KEY REFERENCES ventes(id) ON DELETE CASCADE,
  entreprise_id INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  jeton         VARCHAR(30) NOT NULL UNIQUE,
  image         BYTEA NOT NULL,
  image_type    VARCHAR(20) NOT NULL,
  apercu        BYTEA NOT NULL,
  cree_le       TIMESTAMPTZ NOT NULL DEFAULT now(),
  modifie_le    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------
-- Ventes enregistrées hors connexion puis synchronisées
-- ---------------------------------------------------------------
ALTER TABLE ventes ADD COLUMN IF NOT EXISTS cle VARCHAR(64);
ALTER TABLE ventes ADD COLUMN IF NOT EXISTS hors_ligne BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE ventes ADD COLUMN IF NOT EXISTS anomalie VARCHAR(500);
ALTER TABLE ventes ADD COLUMN IF NOT EXISTS anomalie_verifiee BOOLEAN NOT NULL DEFAULT false;
-- Une même vente envoyée deux fois (coupure réseau au mauvais moment) n'est enregistrée qu'une fois
CREATE UNIQUE INDEX IF NOT EXISTS ventes_cle_uniq ON ventes (entreprise_id, cle) WHERE cle IS NOT NULL;

-- ---------------------------------------------------------------
-- Limitation de débit partagée entre instances (serverless)
-- La clé est un hachage : ni e-mail ni adresse IP en clair.
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS limites_requetes (
  cle       VARCHAR(64) PRIMARY KEY,
  compteur  INT NOT NULL,
  expire_le TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS limites_requetes_expire_idx ON limites_requetes (expire_le);

-- ---------------------------------------------------------------
-- Partenaires / sponsors (marques et distributeurs)
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sponsors (
  id                 SERIAL PRIMARY KEY,
  nom                VARCHAR(120) NOT NULL,
  description        VARCHAR(500),
  site_web           VARCHAR(150),
  telephone_commande VARCHAR(20),               -- WhatsApp du distributeur, format international sans « + »
  statut             VARCHAR(20) NOT NULL DEFAULT 'actif' CHECK (statut IN ('actif', 'suspendu')),
  debut              DATE,                      -- période du contrat ; vide = sans limite
  fin                DATE,
  jeton_rapport      VARCHAR(64) NOT NULL UNIQUE, -- adresse secrète du rapport de statistiques
  cree_le            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sponsor_images (
  sponsor_id INT PRIMARY KEY REFERENCES sponsors(id) ON DELETE CASCADE,
  logo       BYTEA NOT NULL,
  logo_type  VARCHAR(20) NOT NULL,
  modifie_le TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sponsor_offres (
  id         SERIAL PRIMARY KEY,
  sponsor_id INT NOT NULL REFERENCES sponsors(id) ON DELETE CASCADE,
  titre      VARCHAR(120) NOT NULL,
  texte      VARCHAR(300),
  debut      DATE NOT NULL DEFAULT CURRENT_DATE,
  fin        DATE,
  actif      BOOLEAN NOT NULL DEFAULT true,
  cree_le    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sponsor_offres_sponsor_idx ON sponsor_offres (sponsor_id);
-- Une ligne par boutique, offre, type (vue ou clic) et jour : sert à compter des boutiques distinctes
CREATE TABLE IF NOT EXISTS sponsor_evenements (
  offre_id      INT NOT NULL REFERENCES sponsor_offres(id) ON DELETE CASCADE,
  entreprise_id INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  type          VARCHAR(10) NOT NULL CHECK (type IN ('vue', 'clic')),
  jour          DATE NOT NULL DEFAULT CURRENT_DATE,
  PRIMARY KEY (offre_id, entreprise_id, type, jour)
);
CREATE TABLE IF NOT EXISTS commandes_reassort (
  id             SERIAL PRIMARY KEY,
  entreprise_id  INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  sponsor_id     INT NOT NULL REFERENCES sponsors(id) ON DELETE CASCADE,
  utilisateur_id INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  lignes         JSONB NOT NULL,
  note           VARCHAR(300),
  cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS commandes_reassort_entreprise_idx ON commandes_reassort (entreprise_id, id DESC);
CREATE INDEX IF NOT EXISTS commandes_reassort_sponsor_idx ON commandes_reassort (sponsor_id, cree_le DESC);

-- Produit fourni par un partenaire (sert au réassort et aux statistiques du partenaire)
ALTER TABLE produits ADD COLUMN IF NOT EXISTS sponsor_id INT REFERENCES sponsors(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS produits_sponsor_idx ON produits (sponsor_id) WHERE sponsor_id IS NOT NULL;
-- Accord de la boutique pour que ses ventes entrent, de façon anonyme et groupée, dans les statistiques des partenaires
ALTER TABLE entreprises ADD COLUMN IF NOT EXISTS partage_stats BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------
-- Formules d'abonnement (mensuelle / annuelle)
-- ---------------------------------------------------------------
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS plan  VARCHAR(10) NOT NULL DEFAULT 'mensuel';
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS jours INT;

-- ---------------------------------------------------------------
-- Ventes à crédit et remboursements clients
-- ---------------------------------------------------------------
ALTER TABLE ventes DROP CONSTRAINT IF EXISTS ventes_mode_paiement_check;
ALTER TABLE ventes ADD CONSTRAINT ventes_mode_paiement_check CHECK (mode_paiement IN ('especes', 'mobile_money', 'autre', 'credit'));
-- montant_paye : argent réellement conservé (acomptes et règlements, net des sommes rendues) ; rembourse : valeur des articles repris
ALTER TABLE ventes ADD COLUMN IF NOT EXISTS montant_paye INT;
UPDATE ventes SET montant_paye = total WHERE montant_paye IS NULL;
ALTER TABLE ventes ALTER COLUMN montant_paye SET NOT NULL;
ALTER TABLE ventes ALTER COLUMN montant_paye SET DEFAULT 0;
ALTER TABLE ventes ADD COLUMN IF NOT EXISTS rembourse INT NOT NULL DEFAULT 0;
ALTER TABLE ventes ADD COLUMN IF NOT EXISTS echeance DATE;
CREATE INDEX IF NOT EXISTS ventes_credit_idx ON ventes (entreprise_id) WHERE mode_paiement = 'credit';

ALTER TABLE mouvements_stock DROP CONSTRAINT IF EXISTS mouvements_stock_type_check;
ALTER TABLE mouvements_stock ADD CONSTRAINT mouvements_stock_type_check CHECK (type IN ('entree', 'sortie', 'ajustement', 'vente', 'retour'));

CREATE TABLE IF NOT EXISTS reglements (
  id             SERIAL PRIMARY KEY,
  entreprise_id  INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  vente_id       INT NOT NULL REFERENCES ventes(id) ON DELETE CASCADE,
  montant        INT NOT NULL CHECK (montant > 0),
  mode_paiement  VARCHAR(20) NOT NULL DEFAULT 'especes' CHECK (mode_paiement IN ('especes', 'mobile_money', 'autre')),
  utilisateur_id INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reglements_vente_idx ON reglements (vente_id);

CREATE TABLE IF NOT EXISTS remboursements (
  id               SERIAL PRIMARY KEY,
  entreprise_id    INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  vente_id         INT NOT NULL REFERENCES ventes(id) ON DELETE CASCADE,
  numero           INT NOT NULL,
  motif            VARCHAR(255) NOT NULL,
  montant          INT NOT NULL CHECK (montant > 0),
  credit_annule    INT NOT NULL DEFAULT 0 CHECK (credit_annule >= 0),
  montant_rendu    INT NOT NULL DEFAULT 0 CHECK (montant_rendu >= 0),
  mode_paiement    VARCHAR(20) NOT NULL DEFAULT 'especes' CHECK (mode_paiement IN ('especes', 'mobile_money', 'autre')),
  remis_en_stock   BOOLEAN NOT NULL DEFAULT true,
  utilisateur_id   INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  cree_le          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entreprise_id, numero)
);
CREATE INDEX IF NOT EXISTS remboursements_vente_idx ON remboursements (vente_id);

CREATE TABLE IF NOT EXISTS lignes_remboursement (
  id               SERIAL PRIMARY KEY,
  remboursement_id INT NOT NULL REFERENCES remboursements(id) ON DELETE CASCADE,
  ligne_vente_id   INT NOT NULL REFERENCES lignes_vente(id) ON DELETE CASCADE,
  nom_produit      VARCHAR(150) NOT NULL,
  quantite         INT NOT NULL CHECK (quantite > 0),
  prix_unitaire    INT NOT NULL CHECK (prix_unitaire >= 0),
  sous_total       INT NOT NULL CHECK (sous_total >= 0)
);
CREATE INDEX IF NOT EXISTS lignes_remboursement_idx ON lignes_remboursement (remboursement_id);

-- ---------------------------------------------------------------
-- Remise à zéro du tableau de bord (fin d'inventaire) : une date de départ, rien n'est supprimé
-- ---------------------------------------------------------------
ALTER TABLE entreprises ADD COLUMN IF NOT EXISTS tableau_depuis TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS tableau_remises (
  id             SERIAL PRIMARY KEY,
  entreprise_id  INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  utilisateur_id INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  admin_id       INT REFERENCES admins_plateforme(id) ON DELETE SET NULL,
  note           VARCHAR(255),
  cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tableau_remises_idx ON tableau_remises (entreprise_id, cree_le DESC);

-- ---------------------------------------------------------------
-- Inventaire : comptage du stock avec la secrétaire, écarts, validation
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventaires (
  id            SERIAL PRIMARY KEY,
  entreprise_id INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  numero        INT NOT NULL,
  statut        VARCHAR(12) NOT NULL DEFAULT 'en_cours' CHECK (statut IN ('en_cours', 'valide', 'annule')),
  note          VARCHAR(255),
  cree_par      INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  valide_par    INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  cree_le       TIMESTAMPTZ NOT NULL DEFAULT now(),
  termine_le    TIMESTAMPTZ,
  tableau_remis BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (entreprise_id, numero)
);
-- Un seul inventaire en cours à la fois par entreprise
CREATE UNIQUE INDEX IF NOT EXISTS inventaire_en_cours_uniq ON inventaires (entreprise_id) WHERE statut = 'en_cours';

CREATE TABLE IF NOT EXISTS lignes_inventaire (
  id                SERIAL PRIMARY KEY,
  inventaire_id     INT NOT NULL REFERENCES inventaires(id) ON DELETE CASCADE,
  produit_id        INT REFERENCES produits(id) ON DELETE SET NULL,
  nom_produit       VARCHAR(150) NOT NULL,
  categorie         VARCHAR(100),
  unite             VARCHAR(30),
  prix_achat        INT NOT NULL DEFAULT 0,
  quantite_comptee  INT CHECK (quantite_comptee >= 0),
  stock_au_comptage INT,
  compte_par        INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  compte_le         TIMESTAMPTZ,
  ecart_applique    INT
);
CREATE INDEX IF NOT EXISTS lignes_inventaire_idx ON lignes_inventaire (inventaire_id);

-- ---------------------------------------------------------------
-- Bilans enregistrés (ventes du jour, de la semaine, du mois…) : instantané figé, imprimable en PDF
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bilans (
  id            SERIAL PRIMARY KEY,
  entreprise_id INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  numero        INT NOT NULL,
  du            DATE NOT NULL,
  au            DATE NOT NULL,
  note          VARCHAR(255),
  donnees       JSONB NOT NULL,
  cree_par      INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  cree_le       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entreprise_id, numero)
);
CREATE INDEX IF NOT EXISTS bilans_idx ON bilans (entreprise_id, cree_le DESC);

-- ---------------------------------------------------------------
-- Gouvernance à trois administrateurs : Super admin, Finance & commerce, Sécurité informatique
-- Les comptes administrateurs restent dans « admins_plateforme » (existante) : on y ajoute un rôle.
-- Les permissions par défaut des rôles sont insérées par server/lib/rbac.js (seedSql) à chaque changement du catalogue.
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_roles (
  code        VARCHAR(20) PRIMARY KEY,
  libelle     VARCHAR(80) NOT NULL,
  description VARCHAR(300)
);
INSERT INTO admin_roles (code, libelle, description) VALUES
  ('SUPER_ADMIN', 'Super administrateur', 'Propriétaire de la plateforme : tous les privilèges, validation des opérations sensibles'),
  ('FINANCE_ADMIN', 'Administrateur financier et commercial', 'Finances, abonnements, agrégateurs de paiement, relances, tarification, départs'),
  ('SECURITY_ADMIN', 'Administrateur de sécurité informatique', 'Accès, sessions, journaux, alertes et rapports de sécurité (informatique uniquement)')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS admin_permissions (
  code    VARCHAR(60) PRIMARY KEY,
  libelle VARCHAR(200) NOT NULL,
  domaine VARCHAR(10) NOT NULL CHECK (domaine IN ('super', 'finance', 'securite'))
);
CREATE TABLE IF NOT EXISTS admin_role_permissions (
  role       VARCHAR(20) NOT NULL REFERENCES admin_roles(code) ON DELETE CASCADE,
  permission VARCHAR(60) NOT NULL REFERENCES admin_permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role, permission)
);

ALTER TABLE admins_plateforme ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'SUPER_ADMIN' REFERENCES admin_roles(code);
ALTER TABLE admins_plateforme ADD COLUMN IF NOT EXISTS mdp_temporaire BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE admins_plateforme ADD COLUMN IF NOT EXISTS derniere_connexion TIMESTAMPTZ;
ALTER TABLE admins_plateforme ADD COLUMN IF NOT EXISTS bloque_jusqua TIMESTAMPTZ;
ALTER TABLE admins_plateforme ADD COLUMN IF NOT EXISTS cree_par INT;

-- Sessions des administrateurs (jeton lié à une session révocable)
CREATE TABLE IF NOT EXISTS admin_sessions (
  id                UUID PRIMARY KEY,
  admin_id          INT NOT NULL REFERENCES admins_plateforme(id) ON DELETE CASCADE,
  ip                VARCHAR(64),
  navigateur        VARCHAR(200),
  cree_le           TIMESTAMPTZ NOT NULL DEFAULT now(),
  derniere_activite TIMESTAMPTZ NOT NULL DEFAULT now(),
  expire_le         TIMESTAMPTZ NOT NULL,
  revoquee_le       TIMESTAMPTZ,
  revoquee_par      INT,
  motif_revocation  VARCHAR(120)
);
CREATE INDEX IF NOT EXISTS admin_sessions_admin_idx ON admin_sessions (admin_id, cree_le DESC);

-- Historique des connexions (administrateurs et utilisateurs des entreprises)
CREATE TABLE IF NOT EXISTS connexions_journal (
  id            BIGSERIAL PRIMARY KEY,
  type_compte   VARCHAR(10) NOT NULL CHECK (type_compte IN ('admin', 'entreprise')),
  compte_id     INT,
  entreprise_id INT,
  email         VARCHAR(150),
  evenement     VARCHAR(12) NOT NULL CHECK (evenement IN ('connexion', 'echec', 'deconnexion')),
  motif         VARCHAR(80),
  ip            VARCHAR(64),
  navigateur    VARCHAR(200),
  cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS connexions_journal_date_idx ON connexions_journal (cree_le DESC);
CREATE INDEX IF NOT EXISTS connexions_journal_email_idx ON connexions_journal (email, cree_le DESC);
CREATE INDEX IF NOT EXISTS connexions_journal_ip_idx ON connexions_journal (ip, cree_le DESC);

-- Journal d'audit : AJOUT SEULEMENT. Un déclencheur refuse toute modification ou suppression, quel que soit le compte.
CREATE TABLE IF NOT EXISTS audit_journal (
  id          BIGSERIAL PRIMARY KEY,
  cree_le     TIMESTAMPTZ NOT NULL DEFAULT now(),
  admin_id    INT,
  admin_email VARCHAR(150),
  role        VARCHAR(20),
  action      VARCHAR(80) NOT NULL,
  cible_type  VARCHAR(40),
  cible_id    VARCHAR(60),
  details     JSONB,
  ip          VARCHAR(64),
  resultat    VARCHAR(10) NOT NULL DEFAULT 'succes' CHECK (resultat IN ('succes', 'refuse', 'echec'))
);
CREATE INDEX IF NOT EXISTS audit_journal_date_idx ON audit_journal (cree_le DESC);
CREATE INDEX IF NOT EXISTS audit_journal_admin_idx ON audit_journal (admin_id, cree_le DESC);
CREATE INDEX IF NOT EXISTS audit_journal_action_idx ON audit_journal (action, cree_le DESC);

CREATE OR REPLACE FUNCTION audit_journal_proteger() RETURNS trigger AS $fn$
BEGIN
  RAISE EXCEPTION 'Le journal d''audit est protégé : modification et suppression interdites.' USING ERRCODE = '42501';
END;
$fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS audit_journal_no_change ON audit_journal;
CREATE TRIGGER audit_journal_no_change BEFORE UPDATE OR DELETE ON audit_journal FOR EACH ROW EXECUTE FUNCTION audit_journal_proteger();
DROP TRIGGER IF EXISTS audit_journal_no_truncate ON audit_journal;
CREATE TRIGGER audit_journal_no_truncate BEFORE TRUNCATE ON audit_journal FOR EACH STATEMENT EXECUTE FUNCTION audit_journal_proteger();

-- Alertes et incidents de sécurité informatique
CREATE TABLE IF NOT EXISTS security_alerts (
  id          SERIAL PRIMARY KEY,
  type        VARCHAR(40) NOT NULL,
  gravite     VARCHAR(10) NOT NULL DEFAULT 'moyenne' CHECK (gravite IN ('faible', 'moyenne', 'haute', 'critique')),
  statut      VARCHAR(12) NOT NULL DEFAULT 'ouverte' CHECK (statut IN ('ouverte', 'en_cours', 'traitee', 'faux_positif')),
  titre       VARCHAR(200) NOT NULL,
  details     JSONB,
  type_compte VARCHAR(10),
  compte_id   INT,
  email       VARCHAR(150),
  ip          VARCHAR(64),
  signalee_super BOOLEAN NOT NULL DEFAULT false,
  note        VARCHAR(500),
  traitee_par INT,
  cree_le     TIMESTAMPTZ NOT NULL DEFAULT now(),
  traitee_le  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS security_alerts_idx ON security_alerts (statut, cree_le DESC);

-- Blocage temporaire et révocation des sessions des utilisateurs d'entreprise
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS bloque_jusqua TIMESTAMPTZ;
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS sessions_revoquees_le TIMESTAMPTZ;

-- Clôture contrôlée d'une entreprise (les données sont conservées)
ALTER TABLE entreprises ADD COLUMN IF NOT EXISTS cloture_le TIMESTAMPTZ;
ALTER TABLE entreprises ADD COLUMN IF NOT EXISTS conservation_jusqua DATE;

-- Agrégateurs de paiement : métadonnées. Les clés secrètes sont chiffrées dans plateforme_parametres (jamais ici).
CREATE TABLE IF NOT EXISTS payment_providers (
  code         VARCHAR(20) PRIMARY KEY,
  libelle      VARCHAR(80) NOT NULL,
  actif        BOOLEAN NOT NULL DEFAULT true,
  url_service  VARCHAR(300),
  url_callback VARCHAR(300),
  url_webhook  VARCHAR(300),
  notes        VARCHAR(500),
  modifie_le   TIMESTAMPTZ NOT NULL DEFAULT now(),
  modifie_par  INT
);
-- SasPay est l'unique agrégateur : tout paiement de la plateforme passe par lui.
INSERT INTO payment_providers (code, libelle, actif) VALUES
  ('saspay', 'SasPay', true)
ON CONFLICT (code) DO NOTHING;
-- Anciens agrégateurs retirés (leurs paiements passés restent dans « paiements » pour la comptabilité et les documents)
DELETE FROM payment_providers WHERE code IN ('kkiapay', 'fedapay', 'cinetpay');
-- Identifiant de la session de paiement hébergée chez SasPay : lie la ligne de paiement à la session créée par le serveur
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS reference_session VARCHAR(120);
CREATE INDEX IF NOT EXISTS paiements_session_idx ON paiements (reference_session) WHERE reference_session IS NOT NULL;

-- Demandes soumises au Super admin (prolongation, tarif, activation d'un fournisseur, engagement, départs, résiliation)
CREATE TABLE IF NOT EXISTS subscription_management_requests (
  id            SERIAL PRIMARY KEY,
  type          VARCHAR(30) NOT NULL CHECK (type IN ('prolongation', 'tarif', 'agregateur', 'engagement', 'depart_agent', 'resiliation')),
  statut        VARCHAR(12) NOT NULL DEFAULT 'en_attente' CHECK (statut IN ('brouillon', 'en_attente', 'approuvee', 'refusee', 'annulee')),
  entreprise_id INT REFERENCES entreprises(id) ON DELETE SET NULL,
  demandeur_id  INT,
  demandeur_nom VARCHAR(150),
  resume        VARCHAR(300) NOT NULL,
  motif         VARCHAR(1000),
  donnees       JSONB NOT NULL DEFAULT '{}'::jsonb,
  verification  JSONB,
  decide_par    INT,
  decide_nom    VARCHAR(150),
  decide_le     TIMESTAMPTZ,
  decision_note VARCHAR(500),
  cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS smr_statut_idx ON subscription_management_requests (statut, cree_le DESC);

-- Entreprises en difficulté de paiement (situation enregistrée, délai proposé)
CREATE TABLE IF NOT EXISTS entreprises_difficultes (
  id            SERIAL PRIMARY KEY,
  entreprise_id INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  situation     VARCHAR(1000) NOT NULL,
  delai_jours   INT CHECK (delai_jours IS NULL OR delai_jours BETWEEN 1 AND 180),
  statut        VARCHAR(10) NOT NULL DEFAULT 'ouverte' CHECK (statut IN ('ouverte', 'resolue')),
  demande_id    INT REFERENCES subscription_management_requests(id) ON DELETE SET NULL,
  cree_par      INT,
  cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS entreprises_difficultes_idx ON entreprises_difficultes (entreprise_id, cree_le DESC);

-- Relances d'abonnement
CREATE TABLE IF NOT EXISTS subscription_reminders (
  id            SERIAL PRIMARY KEY,
  entreprise_id INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  type          VARCHAR(20) NOT NULL CHECK (type IN ('avant_expiration', 'apres_expiration', 'impaye', 'manuelle')),
  canal         VARCHAR(10) NOT NULL CHECK (canal IN ('email', 'whatsapp')),
  statut        VARCHAR(12) NOT NULL DEFAULT 'programmee' CHECK (statut IN ('programmee', 'en_cours', 'envoyee', 'echec', 'annulee')),
  sujet         VARCHAR(200),
  message       TEXT NOT NULL,
  programmee_le TIMESTAMPTZ NOT NULL DEFAULT now(),
  envoyee_le    TIMESTAMPTZ,
  erreur        VARCHAR(300),
  reponse       VARCHAR(1000),
  reponse_le    TIMESTAMPTZ,
  cle           VARCHAR(80),
  cree_par      INT,
  cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS subscription_reminders_cle_uniq ON subscription_reminders (cle) WHERE cle IS NOT NULL;
CREATE INDEX IF NOT EXISTS subscription_reminders_due_idx ON subscription_reminders (statut, programmee_le);
CREATE INDEX IF NOT EXISTS subscription_reminders_ent_idx ON subscription_reminders (entreprise_id, cree_le DESC);

-- Dépenses de la plateforme (hébergement, domaines, serveurs, services externes) et budgets
CREATE TABLE IF NOT EXISTS hosting_expenses (
  id           SERIAL PRIMARY KEY,
  categorie    VARCHAR(20) NOT NULL CHECK (categorie IN ('hebergement', 'domaine', 'serveur', 'service_externe', 'autre')),
  libelle      VARCHAR(150) NOT NULL,
  fournisseur  VARCHAR(100),
  montant      INT NOT NULL CHECK (montant > 0),
  periodicite  VARCHAR(10) NOT NULL DEFAULT 'ponctuelle' CHECK (periodicite IN ('mensuelle', 'annuelle', 'ponctuelle')),
  date_depense DATE NOT NULL DEFAULT CURRENT_DATE,
  statut       VARCHAR(12) NOT NULL DEFAULT 'validee' CHECK (statut IN ('en_attente', 'validee', 'refusee', 'annulee')),
  demande_id   INT REFERENCES subscription_management_requests(id) ON DELETE SET NULL,
  cree_par     INT,
  cree_le      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hosting_expenses_date_idx ON hosting_expenses (date_depense DESC);

CREATE TABLE IF NOT EXISTS budgets_plateforme (
  mois      CHAR(7) NOT NULL,
  categorie VARCHAR(20) NOT NULL,
  montant   INT NOT NULL CHECK (montant >= 0),
  PRIMARY KEY (mois, categorie)
);

-- Exports / sauvegardes logiques lancés depuis l'espace Super admin
CREATE TABLE IF NOT EXISTS sauvegardes_journal (
  id        SERIAL PRIMARY KEY,
  admin_id  INT,
  tables    VARCHAR(500),
  lignes    INT,
  octets    INT,
  cree_le   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------
-- Consentements : ce que l'utilisateur a accepté ou retiré (version du texte + date). Volontairement SANS adresse IP.
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS consentements (
  id            SERIAL PRIMARY KEY,
  entreprise_id INT NOT NULL REFERENCES entreprises(id) ON DELETE CASCADE,
  utilisateur_id INT REFERENCES utilisateurs(id) ON DELETE SET NULL,
  type          VARCHAR(20) NOT NULL CHECK (type IN ('conditions', 'confidentialite', 'partage_stats')),
  version       VARCHAR(20) NOT NULL,
  accepte       BOOLEAN NOT NULL,
  cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS consentements_ent_idx ON consentements (entreprise_id, type, cree_le DESC);

-- ---------------------------------------------------------------
-- Confirmation de l'adresse e-mail à la création d'un espace (code à 6 chiffres envoyé par e-mail)
-- email_verifie_le NULL = adresse jamais confirmée : connexion refusée tant que le code n'est pas saisi.
-- Les comptes déjà existants sont considérés comme confirmés (une seule fois, au moment où la colonne est créée).
-- ---------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'utilisateurs' AND column_name = 'email_verifie_le'
  ) THEN
    ALTER TABLE utilisateurs ADD COLUMN email_verifie_le TIMESTAMPTZ;
    UPDATE utilisateurs SET email_verifie_le = now();
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS verifications_email (
  id             SERIAL PRIMARY KEY,
  utilisateur_id INT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  code_hash      VARCHAR(64) NOT NULL,
  expire_le      TIMESTAMPTZ NOT NULL,
  tentatives     INT NOT NULL DEFAULT 0,
  cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS verifications_email_user_idx ON verifications_email (utilisateur_id, cree_le DESC);

-- ---- Permissions par défaut des rôles d'administration ----
INSERT INTO admin_permissions (code, libelle, domaine) VALUES ('super.dashboard', 'Tableau de bord général', 'super'), ('admins.gerer', 'Créer, modifier et suspendre les comptes administrateurs', 'super'), ('permissions.gerer', 'Gérer les rôles et les permissions', 'super'), ('demandes.valider', 'Valider ou refuser les demandes exceptionnelles et opérations sensibles', 'super'), ('entreprises.gerer', 'Gérer les entreprises clientes (statut, accès, remise à zéro)', 'super'), ('abonnements.gerer', 'Offrir des jours, suspendre ou réactiver un abonnement', 'super'), ('parametres.lire', 'Consulter les paramètres généraux', 'super'), ('parametres.ecrire', 'Modifier les paramètres généraux et les tarifs', 'super'), ('sponsors.gerer', 'Gérer les sponsors et leurs offres', 'super'), ('systeme.gerer', 'Sauvegardes et paramètres système', 'super'), ('journal.lire', 'Consulter toute l''activité de la plateforme', 'super'), ('conformite.lire', 'Consulter la conformité (mentions légales, outils tiers, consentements)', 'super'), ('finance.dashboard', 'Tableau de bord financier', 'finance'), ('finance.entreprises.lire', 'Consulter les entreprises clientes (lecture)', 'finance'), ('finance.paiements.lire', 'Consulter les paiements et transactions', 'finance'), ('finance.agregateurs.lire', 'Consulter les agrégateurs de paiement', 'finance'), ('finance.agregateurs.gerer', 'Configurer les agrégateurs (URL, clés)', 'finance'), ('finance.abonnements.lire', 'Consulter les abonnements', 'finance'), ('finance.factures', 'Générer factures et reçus', 'finance'), ('finance.relances', 'Gérer les relances d''abonnement', 'finance'), ('finance.difficultes', 'Suivre les entreprises en difficulté', 'finance'), ('finance.depenses', 'Suivre les dépenses et préparer les budgets', 'finance'), ('finance.tarifs', 'Proposer des tarifs', 'finance'), ('finance.rapports', 'Rapports de rentabilité', 'finance'), ('finance.departs', 'Départs d''agents et résiliations d''entreprises', 'finance'), ('securite.dashboard', 'Tableau de bord de sécurité', 'securite'), ('securite.comptes.lire', 'Consulter les comptes et les rôles attribués', 'securite'), ('securite.sessions.lire', 'Consulter les connexions et sessions actives', 'securite'), ('securite.sessions.revoquer', 'Révoquer des sessions', 'securite'), ('securite.comptes.bloquer', 'Bloquer temporairement un compte menacé', 'securite'), ('securite.journaux.lire', 'Consulter les journaux de connexion et d''audit (lecture seule)', 'securite'), ('securite.alertes.gerer', 'Traiter les alertes et incidents', 'securite'), ('securite.rapports.lire', 'Rapports de sécurité', 'securite'), ('securite.signaler', 'Signaler un compte suspect au Super admin', 'securite') ON CONFLICT (code) DO UPDATE SET libelle = EXCLUDED.libelle, domaine = EXCLUDED.domaine;
INSERT INTO admin_role_permissions (role, permission) SELECT 'FINANCE_ADMIN', p FROM unnest(ARRAY['finance.dashboard', 'finance.entreprises.lire', 'finance.paiements.lire', 'finance.agregateurs.lire', 'finance.agregateurs.gerer', 'finance.abonnements.lire', 'finance.factures', 'finance.relances', 'finance.difficultes', 'finance.depenses', 'finance.tarifs', 'finance.rapports', 'finance.departs']::text[]) AS p WHERE NOT EXISTS (SELECT 1 FROM admin_role_permissions WHERE role = 'FINANCE_ADMIN') ON CONFLICT DO NOTHING;
INSERT INTO admin_role_permissions (role, permission) SELECT 'SECURITY_ADMIN', p FROM unnest(ARRAY['securite.dashboard', 'securite.comptes.lire', 'securite.sessions.lire', 'securite.sessions.revoquer', 'securite.comptes.bloquer', 'securite.journaux.lire', 'securite.alertes.gerer', 'securite.rapports.lire', 'securite.signaler']::text[]) AS p WHERE NOT EXISTS (SELECT 1 FROM admin_role_permissions WHERE role = 'SECURITY_ADMIN') ON CONFLICT DO NOTHING;
