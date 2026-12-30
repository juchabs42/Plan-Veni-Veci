// Chiffre ou déchiffre le plan. Le code n'est jamais dans ce dépôt.
//   node tools/plan.mjs chiffrer   training-plan.json plan.enc.json  code.txt
//   node tools/plan.mjs dechiffrer plan.enc.json  training-plan.json code.txt
import { readFileSync, writeFileSync } from 'node:fs';
import { webcrypto as c } from 'node:crypto';
const [mode, from, to, codeFile] = process.argv.slice(2);
const b64 = u => Buffer.from(u).toString('base64'), raw = s => new Uint8Array(Buffer.from(s, 'base64'));
const code = readFileSync(codeFile, 'utf8').toUpperCase().replace(/[^A-Z0-9]/g, '');
const SALT = 'cHJlcGEtYW5kb3JyZS0yMDI3', ITER = 600000; // sel fixe : le téléphone garde la clé d'une semaine à l'autre
const base = await c.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveKey']);
const key = await c.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: raw(SALT), iterations: ITER }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
if (mode === 'chiffrer') {
  const iv = c.getRandomValues(new Uint8Array(12)), text = JSON.stringify(JSON.parse(readFileSync(from, 'utf8')));
  const data = await c.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
  writeFileSync(to, JSON.stringify({ v: 1, salt: SALT, iter: ITER, iv: b64(iv), data: b64(data) }));
} else {
  const f = JSON.parse(readFileSync(from, 'utf8'));
  const text = new TextDecoder().decode(await c.subtle.decrypt({ name: 'AES-GCM', iv: raw(f.iv) }, key, raw(f.data)));
  writeFileSync(to, JSON.stringify(JSON.parse(text), null, 1));
}
