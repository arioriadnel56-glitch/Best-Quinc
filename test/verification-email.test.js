'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { calls, setHandler, startServer } = require('./helpers');
const { env } = require('../server/lib/env');
const verif = require('../server/lib/verification-email');
const jwt = require('../server/lib/jwt');

let srv; let envoyes;
const post = (chemin, corps) => fetch(`${srv.base}${chemin}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
const realFetch = global.fetch;

test.before(async () => {
  srv = await startServer();
  env.verificationEmail = true; env.email.apiKey = 'cle'; env.email.from = 'Best-Quinca <no-reply@exemple.com>';
  envoyes = [];
  global.fetch = (url, opts) => {
    if (String(url).startsWith('https://api.resend.com')) { envoyes.push(JSON.parse(opts.body)); return Promise.resolve({ ok: true, status: 200 }); }
    return realFetch(url, opts);
  };
});
test.after(async () => { global.fetch = realFetch; env.verificationEmail = false; await srv.close(); });

const base = { nom_entreprise: 'Ets Test', nom_complet: 'Jean Test', email: 'j@t.fr', mot_de_passe: 'Brouette-Ciment-47', accepte_conditions: true };

test('inscription : aucun jeton ni code de récupération, un code à 6 chiffres part par e-mail, seule son empreinte est en base', async () => {
  envoyes.length = 0; calls.length = 0;
  setHandler(async (sql) => {
    if (sql.includes('INSERT INTO entreprises')) return { rows: [{ id: 5, nom: 'Ets Test', slug: 'ets-test' }] };
    if (sql.includes('INSERT INTO utilisateurs')) return { rows: [{ id: 8, nom_complet: 'Jean Test', email: 'j@t.fr', role: 'proprietaire' }] };
    return { rows: [] };
  });
  const r = await post('/api/entreprises/inscription', base);
  assert.equal(r.status, 201);
  const j = await r.json();
  assert.equal(j.verification_requise, true);
  assert.equal(j.token, undefined); assert.equal(j.code_recuperation, undefined);
  assert.equal(envoyes.length, 1);
  assert.deepEqual(envoyes[0].to, ['j@t.fr']);
  const code = /Votre code de confirmation Best-Quinca : (\d{6})/.exec(envoyes[0].subject)[1];
  const ins = calls.find((c) => c.sql.includes('INSERT INTO verifications_email'));
  assert.equal(ins.params[1], verif.empreinte(8, code));
  assert.ok(!JSON.stringify(calls).includes(code), 'le code ne doit jamais être envoyé en clair à la base');
  const u = calls.find((c) => c.sql.includes('INSERT INTO utilisateurs'));
  assert.match(u.sql, /NULL\) RETURNING/); assert.equal(u.params[4], null);
});

test('inscription : sans service e-mail configuré, rien n\'est créé', async () => {
  const sauve = env.email.apiKey; env.email.apiKey = ''; calls.length = 0;
  try {
    const r = await post('/api/entreprises/inscription', { ...base, email: 'k@t.fr' });
    assert.equal(r.status, 503);
    assert.equal(calls.filter((c) => /INSERT INTO entreprises/.test(c.sql)).length, 0);
  } finally { env.email.apiKey = sauve; }
});

test('inscription : e-mail impossible à envoyer -> l\'espace créé est retiré', async () => {
  const f = global.fetch; global.fetch = (url, o) => (String(url).startsWith('https://api.resend.com') ? Promise.resolve({ ok: false, status: 422 }) : f(url, o));
  calls.length = 0;
  setHandler(async (sql) => {
    if (sql.includes('INSERT INTO entreprises')) return { rows: [{ id: 6, nom: 'Ets', slug: 'ets' }] };
    if (sql.includes('INSERT INTO utilisateurs')) return { rows: [{ id: 9, nom_complet: 'Jean', email: 'x@t.fr', role: 'proprietaire' }] };
    return { rows: [] };
  });
  try {
    const r = await post('/api/entreprises/inscription', { ...base, email: 'x@t.fr' });
    assert.equal(r.status, 502);
    assert.ok(calls.some((c) => c.sql.startsWith('DELETE FROM entreprises WHERE id = $1') && c.params[0] === 6));
  } finally { global.fetch = f; }
});

const ligne = { id: 8, actif: true, statut: 'actif', entreprise_id: 5, nom: 'Ets Test', slug: 'ets-test' };

test('confirmation : bon code -> jeton + code de récupération ; compte marqué confirmé', async () => {
  calls.length = 0;
  setHandler(async (sql) => {
    if (sql.includes('email_verifie_le IS NULL')) return { rows: [ligne] };
    if (sql.startsWith('UPDATE verifications_email')) return { rows: [{ code_hash: verif.empreinte(8, '123456') }] };
    return { rows: [] };
  });
  const r = await post('/api/entreprises/verifier-email', { slug: 'ets-test', email: 'j@t.fr', code: '123 456' });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(jwt.verify(j.token, env.jwtSecret).sub, 8);
  assert.match(j.code_recuperation, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  assert.ok(calls.some((c) => /UPDATE utilisateurs SET email_verifie_le = now\(\)/.test(c.sql)));
});

test('confirmation : mauvais code, code périmé, compte inconnu ou déjà confirmé -> même refus, rien n\'est confirmé', async () => {
  const cas = [
    async (sql) => (sql.includes('email_verifie_le IS NULL') ? { rows: [ligne] } : sql.startsWith('UPDATE verifications_email') ? { rows: [{ code_hash: verif.empreinte(8, '654321') }] } : { rows: [] }),
    async (sql) => (sql.includes('email_verifie_le IS NULL') ? { rows: [ligne] } : { rows: [] }), // plus d'essais ou expiré : l'UPDATE ne renvoie rien
    async () => ({ rows: [] }),
  ];
  for (const [i, h] of cas.entries()) {
    calls.length = 0; setHandler(h);
    const r = await post('/api/entreprises/verifier-email', { slug: 'ets-test', email: `c${i}@t.fr`, code: '123456' });
    assert.equal(r.status, 400, `cas ${i}`);
    assert.match((await r.json()).erreur, /incorrect ou expiré/);
    assert.equal(calls.filter((c) => /SET email_verifie_le/.test(c.sql)).length, 0, `cas ${i}`);
  }
  assert.equal((await post('/api/entreprises/verifier-email', { slug: 'ets-test', email: 'z@t.fr', code: 'abc' })).status, 400);
});

test('connexion : adresse non confirmée -> 403 EMAIL_NON_VERIFIE (après le bon mot de passe seulement)', async () => {
  const { hashPassword } = require('../server/lib/password');
  const hash = await hashPassword('Brouette-Ciment-47');
  setHandler(async (sql) => (sql.includes('FROM utilisateurs u JOIN entreprises e') && sql.includes('mot_de_passe_hash')
    ? { rows: [{ id: 8, entreprise_id: 5, mot_de_passe_hash: hash, actif: true, bloque_jusqua: null, email_verifie_le: null, statut: 'actif' }] } : { rows: [] }));
  let r = await post('/api/auth/login', { slug: 'ets-test', email: 'nc@t.fr', mot_de_passe: 'Brouette-Ciment-47' });
  assert.equal(r.status, 403); assert.equal((await r.json()).code, 'EMAIL_NON_VERIFIE');
  r = await post('/api/auth/login', { slug: 'ets-test', email: 'nc2@t.fr', mot_de_passe: 'mauvais-mot-de-passe' });
  assert.equal(r.status, 401);
});

test('renvoi du code : réponse identique que le compte existe ou non', async () => {
  envoyes.length = 0; setHandler(async () => ({ rows: [] }));
  const r = await post('/api/entreprises/renvoyer-code', { slug: 'inconnu', email: 'nobody@t.fr' });
  assert.equal(r.status, 200); assert.equal((await r.json()).ok, true); assert.equal(envoyes.length, 0);
});

test('purge : seuls les espaces dont AUCUN utilisateur n\'est confirmé sont supprimés', async () => {
  calls.length = 0;
  await verif.purgerNonConfirmes((t, p) => { calls.push({ sql: t, params: p }); return Promise.resolve({ rows: [] }); });
  assert.match(calls[0].sql, /NOT EXISTS \(SELECT 1 FROM utilisateurs u WHERE u\.entreprise_id = e\.id AND u\.email_verifie_le IS NOT NULL\)/);
});
