-- Best-Quinca — confirmation de l'adresse e-mail à la création d'un espace
-- À coller dans Supabase : SQL Editor > New query > Run.  Peut être rejoué sans risque.
-- (L'application applique déjà ce bloc toute seule au premier appel quand AUTO_MIGRATE=true ;
--  ce fichier sert si vous gérez la base à la main, ou pour vérifier.)
-- Prérequis : les tables « utilisateurs » et « entreprises » existent déjà.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'utilisateurs' AND column_name = 'email_verifie_le'
  ) THEN
    ALTER TABLE utilisateurs ADD COLUMN email_verifie_le TIMESTAMPTZ;
    -- Les comptes déjà existants sont considérés comme confirmés (une seule fois)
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

-- Vérification : doit renvoyer 1 ligne pour chaque requête
SELECT column_name FROM information_schema.columns WHERE table_name = 'utilisateurs' AND column_name = 'email_verifie_le';
SELECT to_regclass('public.verifications_email');
