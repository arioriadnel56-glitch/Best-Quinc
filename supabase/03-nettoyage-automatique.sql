-- Best-Quinca — (FACULTATIF) suppression automatique, toutes les heures, des espaces dont l'e-mail n'a jamais été confirmé (24 h)
-- Utile sur Vercel : il n'y a pas de tâche de fond. Active d'abord l'extension : Supabase > Database > Extensions > pg_cron.

CREATE EXTENSION IF NOT EXISTS pg_cron;

SELECT cron.schedule(
  'bq-purge-espaces-non-confirmes',
  '0 * * * *',
  $$
  DELETE FROM public.entreprises e
   WHERE e.cree_le < now() - interval '24 hours'
     AND EXISTS (SELECT 1 FROM public.utilisateurs u WHERE u.entreprise_id = e.id)
     AND NOT EXISTS (SELECT 1 FROM public.utilisateurs u WHERE u.entreprise_id = e.id AND u.email_verifie_le IS NOT NULL)
  $$
);

-- Pour l'arrêter : SELECT cron.unschedule('bq-purge-espaces-non-confirmes');
