-- Best-Quinca — verrouillage des tables côté Supabase (À EXÉCUTER UNE FOIS, APRÈS la création des tables par l'application)
-- Pourquoi : Supabase expose les tables du schéma « public » par une API publique (clé « anon »).
-- Notre serveur se connecte directement à PostgreSQL (rôle postgres) et n'en a pas besoin : on la ferme.
-- Le serveur n'est pas affecté (le rôle postgres contourne la RLS).

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;

-- Vérification : « rowsecurity » doit être true sur toutes les lignes
SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;
