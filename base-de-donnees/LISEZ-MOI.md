# Base de données Best-Quinca

- **Moteur** : PostgreSQL (Supabase, Neon ou Render), 43 tables, accès par `pg` (connexion directe, pas d'ORM).
- `best-quinca-base-de-donnees.sql` : schéma complet + permissions par défaut des rôles d'administration. Pour une **nouvelle base**.
- `migration-saspay-base-existante.sql` : pour une base **déjà en service** (ajoute `paiements.reference_session`, installe SasPay, retire KkiaPay/FedaPay/CinetPay, ferme les anciens paiements jamais finalisés, supprime les anciennes clés). Rejouable.
- Vous n'avez rien à coller si `AUTO_MIGRATE=true` : l'application applique le schéma toute seule au premier appel.
