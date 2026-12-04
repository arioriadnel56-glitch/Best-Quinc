(() => {
  'use strict';
  const fcfa = (n) => new Intl.NumberFormat('fr-FR').format(n) + ' F CFA';

  const R = window.BQR;
  const cfg = window.BQ_CONFIG || {};

  // Vitrine hébergée à part : les tarifs sont écrits dans la page à la construction. Aucun visiteur ne réveille le serveur pour les lire.
  // Servie par le backend (même domaine) : les tarifs actuels sont lus comme avant.
  if (!cfg.prixStatiques) fetch('/api/config').then((r) => r.json()).then((c) => {
    document.getElementById('prix').textContent = fcfa(c.prix);
    document.getElementById('periode').textContent = c.jours === 30 ? 'par mois' : `pour ${c.jours} jours`;
    const m = (c.plans || []).find((p) => p.id === 'mensuel');
    const a = (c.plans || []).find((p) => p.id === 'annuel');
    const el = document.getElementById('annuel');
    if (el && m && a) {
      const offerts = Math.floor((m.prix * (a.jours / m.jours) - a.prix) / m.prix);
      el.textContent = `Ou ${fcfa(a.prix)} par an${offerts > 0 ? ` : ${offerts} mois offerts` : ''}.`;
    } else if (el) el.remove();
    afficherEssai(c.essai_jours);
  }).catch(() => { /* le texte par défaut reste affiché */ });

  // Essai gratuit : annoncé seulement s'il existe, avec ce qui se passe à sa fin (jamais de prélèvement automatique)
  function afficherEssai(jours) {
    const e = document.getElementById('essai');
    if (!e || !(jours > 0)) return;
    e.textContent = `Essai gratuit de ${jours} jours, sans paiement à l'inscription. Ensuite, rien n'est prélevé automatiquement : vous renouvelez quand vous le décidez. `;
    const a = document.createElement('a'); a.href = '/engagements'; a.textContent = 'Nos engagements'; e.append(a);
  }
  if (cfg.essaiJours > 0) afficherEssai(cfg.essaiJours);

  const formIns = document.getElementById('form-inscription');
  const errIns = document.getElementById('erreur-inscription');
  formIns.addEventListener('submit', async (e) => {
    e.preventDefault();
    errIns.textContent = '';
    const btn = formIns.querySelector('button');
    btn.disabled = true;
    try {
      const body = Object.fromEntries(new FormData(formIns));
      // Consentement explicite : case non cochée par défaut ; la preuve (version, date) est enregistrée côté serveur
      if (!body.accepte_conditions) throw new Error("Cochez la case pour accepter les conditions générales et la politique de confidentialité.");
      body.accepte_conditions = true;
      // Créer un espace est une vraie opération serveur : on s'assure qu'il répond (écran de transition le temps du réveil)
      if (!(await R.garantir({ avecEcran: true }))) throw new Error('Le serveur ne répond pas. Réessayez dans un instant.');
      const res = await fetch(R.url('/api/entreprises/inscription'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.erreur || "L'inscription a échoué.");
      // Confirmation de l'adresse e-mail : un code à 6 chiffres vient d'être envoyé, l'espace s'ouvre après sa saisie
      if (data.verification_requise) { afficherVerification(data); return; }
      localStorage.setItem(`bq:${data.entreprise.slug}:token`, data.token);
      sessionStorage.setItem(`bq:${data.entreprise.slug}:code`, data.code_recuperation);
      location.href = `/app/${data.entreprise.slug}/#/bienvenue`;
    } catch (err) {
      errIns.textContent = err instanceof TypeError ? 'Pas de connexion à internet. Réessayez.' : err.message;
      btn.disabled = false;
    }
  });

  // Écran de saisie du code reçu par e-mail (remplace le formulaire d'inscription)
  function afficherVerification({ email, entreprise, expire_minutes: minutes }) {
    const el = (tag, attrs, ...kids) => { const n = document.createElement(tag); Object.assign(n, attrs || {}); n.append(...kids.filter(Boolean)); return n; };
    const champ = el('input', { name: 'code', required: true, maxLength: 6, inputMode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]{6}', placeholder: '123456' });
    const err = el('p', { className: 'erreur', role: 'alert' });
    const info = el('p', { className: 'aide', role: 'status' });
    const btn = el('button', { className: 'btn primaire gros', type: 'submit' }, 'Confirmer mon adresse');
    const renvoi = el('button', { className: 'lien-btn', type: 'button' }, 'Renvoyer le code');
    const retour = el('button', { className: 'lien-btn', type: 'button' }, 'Modifier mon adresse e-mail');
    retour.addEventListener('click', () => location.reload());
    renvoi.addEventListener('click', async () => {
      err.textContent = ''; info.textContent = ''; renvoi.disabled = true;
      try {
        const r = await fetch(R.url('/api/entreprises/renvoyer-code'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug: entreprise.slug, email }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.erreur || "Envoi impossible pour l'instant.");
        info.textContent = 'Un nouveau code vient d\'être envoyé.';
      } catch (e) { err.textContent = e instanceof TypeError ? 'Pas de connexion à internet. Réessayez.' : e.message; }
      setTimeout(() => { renvoi.disabled = false; }, 30000);
    });
    const form = el('form', { className: 'carte', noValidate: true },
      el('h2', {}, 'Confirmez votre adresse e-mail'),
      el('p', {}, `Un code à 6 chiffres a été envoyé à ${email}. Il est valable ${minutes || 15} minutes. Pensez à regarder dans vos courriers indésirables.`),
      el('label', { className: 'champ' }, el('span', {}, 'Code reçu par e-mail'), champ),
      err, info, btn, renvoi, retour);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = ''; btn.disabled = true;
      try {
        const r = await fetch(R.url('/api/entreprises/verifier-email'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug: entreprise.slug, email, code: champ.value }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.erreur || 'Confirmation impossible.');
        localStorage.setItem(`bq:${d.entreprise.slug}:token`, d.token);
        sessionStorage.setItem(`bq:${d.entreprise.slug}:code`, d.code_recuperation);
        location.href = `/app/${d.entreprise.slug}/#/bienvenue`;
      } catch (ex) {
        err.textContent = ex instanceof TypeError ? 'Pas de connexion à internet. Réessayez.' : ex.message;
        btn.disabled = false;
      }
    });
    formIns.replaceWith(form);
    champ.focus();
  }

  document.getElementById('form-acces').addEventListener('submit', (e) => {
    e.preventDefault();
    const slug = new FormData(e.target).get('slug').toString().trim().toLowerCase().replace(/^\/?(app\/)?/, '').replace(/\/.*$/, '');
    if (slug) location.href = `/app/${encodeURIComponent(slug)}/`;
  });
})();
