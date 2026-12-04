# Supabase + Vercel + confirmation par e-mail

## 1. Supabase : la base
1. Créez un projet Supabase (région proche de Vercel `fra1` : Frankfurt).
2. **Connect** (en haut) → **Transaction pooler** → copiez l'URL (port **6543**, hôte `…pooler.supabase.com`, utilisateur `postgres.xxxx`).
   N'utilisez pas la « Direct connection » : elle ne fonctionne pas sur Vercel (IPv6 uniquement).
3. Remplacez `[YOUR-PASSWORD]` par votre mot de passe (caractères spéciaux encodés : `@` → `%40`, `#` → `%23`…).
   **Ne gardez pas `?sslmode=require`** dans l'URL : mettez plutôt `PGSSL=true`.

## 2. Vercel : les variables d'environnement
| Variable | Valeur |
|---|---|
| `DATABASE_URL` | URL du Transaction pooler (étape 1) |
| `PGSSL` | `true` |
| `JWT_SECRET` | `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `PUBLIC_URL` | `https://votre-projet.vercel.app` |
| `EMAIL_API_KEY` | clé de votre service d'e-mail (étape 3) |
| `EMAIL_FROM` | `Best-Quinca <contact@votre-domaine.com>` |
| `EMAIL_PROVIDER` | `resend` (défaut) ou `brevo` |
| `EMAIL_VERIFICATION` | `true` (défaut) |
| `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD` | premier compte super admin (retirez le mot de passe ensuite) |
| `CRON_SECRET` | 24 caractères minimum (relances d'abonnement) |
| `SASPAY_API_KEY`, `SASPAY_WEBHOOK_SECRET` | facultatif : à défaut, saisis dans `/admin` → Paramètres (étape 3 bis) |

Déployez : au premier appel, l'application crée toutes les tables (y compris la confirmation d'e-mail).

## 3. Envoi des e-mails (obligatoire)
Sans service d'envoi, la création d'espace est refusée (503) : le code ne pourrait pas partir.
- **Resend** : ajoutez et vérifiez **votre nom de domaine** (DNS). Sans domaine vérifié, Resend n'envoie qu'à votre propre adresse.
- **Brevo** (`EMAIL_PROVIDER=brevo`) : validez une adresse d'expéditeur (ou un domaine) dans Brevo > Expéditeurs.

## 3 bis. Paiement : SasPay (seul agrégateur)
1. Créez votre compte sur SasPay et récupérez la **clé API secrète** (`sk_test_…` pour essayer, `sk_live_…` pour encaisser pour de vrai).
2. Connectez-vous à `/admin` → **Paramètres** → carte *Paiement SasPay* : collez la clé. Elle est chiffrée et ne s'affiche plus jamais.
3. Dans SasPay → **Webhooks**, créez un webhook vers l'adresse affichée dans cette même carte (`https://votre-projet.vercel.app/api/webhooks/saspay`), puis collez son **secret** dans Paramètres.
4. Faites un paiement de test avec la clé `sk_test_…` avant de passer à `sk_live_…`.

## 4. Supabase SQL Editor : à coller dans cet ordre
1. (Après le premier déploiement) `supabase/02-securite-rls.sql` — ferme l'API publique de Supabase sur vos tables.
2. (Facultatif) `supabase/03-nettoyage-automatique.sql` — nettoie les espaces jamais confirmés.
3. `supabase/01-confirmation-email.sql` et `supabase/04-saspay.sql` seulement si vous avez désactivé `AUTO_MIGRATE` (sinon l'application les applique toute seule). `04-saspay.sql` retire aussi les anciennes clés KkiaPay/FedaPay enregistrées.

## 5. Ce que vit une entreprise
1. Formulaire de création → un code à 6 chiffres arrive par e-mail (valable 15 min, 5 essais, renvoi après 60 s).
2. Code saisi → espace ouvert, code de récupération affiché une fois, essai/abonnement comme avant.
3. Tant que l'adresse n'est pas confirmée, la connexion est refusée et propose de saisir/renvoyer le code.
4. Les employés créés par le propriétaire n'ont pas à confirmer d'e-mail. Les comptes déjà existants sont considérés comme confirmés.
