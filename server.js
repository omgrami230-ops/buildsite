// Répertoire des builds — serveur sans dépendance (Node 18+)
// Variables d'environnement :
//   ADMIN_PASSWORD  (obligatoire) mot de passe de l'accès administrateur
//   SESSION_SECRET  (conseillé)   longue chaîne aléatoire pour signer les sessions
//   DATA_DIR        (facultatif)  dossier de builds.json ; par défaut le volume Railway (RAILWAY_VOLUME_MOUNT_PATH), sinon ./data
//   PORT            (fourni par Railway)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update('builds:' + ADMIN_PASSWORD).digest('hex');
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'builds.json');
const SEED_FILE = path.join(__dirname, 'seed.json');
// La page peut être dans public/index.html (normal) ou à la racine (si le dossier public a été perdu à l'envoi)
const PUBLIC = path.join(__dirname, 'public');
const INDEX = [path.join(PUBLIC, 'index.html'), path.join(__dirname, 'index.html'), path.join(process.cwd(), 'public', 'index.html'), path.join(process.cwd(), 'index.html')].find((f) => fs.existsSync(f)) || null;
const HAS_PUBLIC = !!INDEX && INDEX.startsWith(PUBLIC + path.sep);
const SESSION_DAYS = 7;
const MAX_BODY = 5 * 1024 * 1024;
const CATS = ['academie', 'cours', 'village', 'ministere', 'factions', 'event'];

if (!ADMIN_PASSWORD) console.warn('[!] ADMIN_PASSWORD n’est pas défini : la connexion administrateur est désactivée.');

// ---------- stockage ----------
let builds = [];
function load() {
  fs.mkdirSync(DATA_DIR, {recursive: true});
  if (fs.existsSync(DATA_FILE)) {
    builds = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')).builds || [];
  } else {
    builds = fs.existsSync(SEED_FILE) ? (JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')).builds || []) : [];
    persist();
  }
  console.log(`${builds.length} build(s) chargé(s) depuis ${DATA_FILE}`);
}
let writing = Promise.resolve();
function persist() {
  const json = JSON.stringify({builds}, null, 1);
  writing = writing.then(() => new Promise((ok) => {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFile(tmp, json, (e) => {
      if (e) { console.error('Écriture impossible', e); return ok(); }
      fs.rename(tmp, DATA_FILE, (e2) => { if (e2) console.error('Renommage impossible', e2); ok(); });
    });
  }));
  return writing;
}

// ---------- sessions signées (cookie HttpOnly) ----------
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
function makeToken() {
  const exp = Date.now() + SESSION_DAYS * 864e5;
  const v = `admin.${exp}`;
  return `${v}.${sign(v)}`;
}
function isAdmin(req) {
  const m = /(?:^|;\s*)bsess=([^;]+)/.exec(req.headers.cookie || '');
  if (!m || !ADMIN_PASSWORD) return false;
  const parts = decodeURIComponent(m[1]).split('.');
  if (parts.length !== 3) return false;
  const v = parts[0] + '.' + parts[1], sig = Buffer.from(parts[2]), good = Buffer.from(sign(v));
  return sig.length === good.length && crypto.timingSafeEqual(sig, good) && Number(parts[1]) > Date.now();
}
function cookie(req, value, maxAge) {
  const secure = (req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : '';
  return `bsess=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}
function checkPassword(given) {
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return ADMIN_PASSWORD.length > 0 && crypto.timingSafeEqual(a, b);
}
// limite : 8 essais ratés par IP sur 15 minutes
const tries = new Map();
function ipOf(req) { return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(); }
function blocked(ip) {
  const t = tries.get(ip); if (!t) return false;
  if (Date.now() - t.first > 15 * 60e3) { tries.delete(ip); return false; }
  return t.n >= 8;
}
function fail(ip) { const t = tries.get(ip) || {n: 0, first: Date.now()}; t.n++; tries.set(ip, t); }

// ---------- utilitaires HTTP ----------
function send(res, code, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers});
  res.end(body);
}
function readBody(req) {
  return new Promise((ok, ko) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { ko(Object.assign(new Error('trop gros'), {status: 413})); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { ko(Object.assign(new Error('JSON invalide'), {status: 400})); } });
    req.on('error', ko);
  });
}
function clean(d) {
  const s = (v, n) => String(v ?? '').trim().slice(0, n);
  const out = {name: s(d.name, 80), cat: CATS.includes(d.cat) ? d.cat : 'academie', author: s(d.author, 60), notes: s(d.notes, 1000), code: s(d.code, 4 * 1024 * 1024)};
  if (!out.name || !out.code) throw Object.assign(new Error('Nom et code obligatoires'), {status: 400});
  return out;
}
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon'};
function serveIndex(res) {
  if (!INDEX) {
    res.writeHead(500, {'Content-Type': 'text/plain; charset=utf-8'});
    return res.end('Page introuvable : le fichier public/index.html manque dans le dépôt. Vérifie que le dossier « public » a bien été envoyé sur GitHub.');
  }
  fs.readFile(INDEX, (e, buf) => {
    res.writeHead(e ? 500 : 200, {'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache'});
    res.end(e ? 'Lecture de la page impossible.' : buf);
  });
}
function serveStatic(req, res, pathname) {
  if (pathname === '/' || pathname === '/index.html' || !HAS_PUBLIC) return serveIndex(res);
  const file = path.normalize(path.join(PUBLIC, pathname));
  if (!file.startsWith(PUBLIC + path.sep)) return serveIndex(res);
  fs.readFile(file, (e, buf) => {
    if (e) return serveIndex(res); // adresse inconnue → l'application
    res.writeHead(200, {'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff'});
    res.end(buf);
  });
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/api/health') return send(res, 200, {ok: true});
    if (p === '/api/builds' && req.method === 'GET') return send(res, 200, {builds, admin: isAdmin(req)});
    if (p === '/api/me' && req.method === 'GET') return send(res, 200, {admin: isAdmin(req), enabled: !!ADMIN_PASSWORD});

    if (p === '/api/login' && req.method === 'POST') {
      const ip = ipOf(req);
      if (blocked(ip)) return send(res, 429, {error: 'Trop d’essais. Réessaie dans 15 minutes.'});
      const {password} = await readBody(req);
      if (!ADMIN_PASSWORD) return send(res, 503, {error: 'Aucun mot de passe administrateur n’est configuré sur le serveur.'});
      if (!checkPassword(password)) { fail(ip); await new Promise((r) => setTimeout(r, 600)); return send(res, 401, {error: 'Mot de passe incorrect.'}); }
      tries.delete(ip);
      return send(res, 200, {admin: true}, {'Set-Cookie': cookie(req, makeToken(), SESSION_DAYS * 86400)});
    }
    if (p === '/api/logout' && req.method === 'POST') return send(res, 200, {admin: false}, {'Set-Cookie': cookie(req, '', 0)});

    if (p.startsWith('/api/builds')) {
      if (!isAdmin(req)) return send(res, 401, {error: 'Accès administrateur requis.'});
      const id = decodeURIComponent(p.slice('/api/builds/'.length));
      if (p === '/api/builds' && req.method === 'POST') {
        const d = clean(await readBody(req));
        const b = {id: 'b' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), ...d, date: today()};
        builds.unshift(b); await persist();
        return send(res, 201, {build: b});
      }
      const i = builds.findIndex((b) => b.id === id);
      if (i < 0) return send(res, 404, {error: 'Build introuvable.'});
      if (req.method === 'PUT') { builds[i] = {...builds[i], ...clean(await readBody(req))}; await persist(); return send(res, 200, {build: builds[i]}); }
      if (req.method === 'DELETE') { builds.splice(i, 1); await persist(); return send(res, 200, {ok: true}); }
      return send(res, 405, {error: 'Méthode non permise.'});
    }
    if (p.startsWith('/api/')) return send(res, 404, {error: 'Introuvable.'});
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    serveStatic(req, res, p);
  } catch (e) {
    send(res, e.status || 500, {error: e.status ? e.message : 'Erreur serveur.'});
    if (!e.status) console.error(e);
  }
});

load();
console.log(INDEX ? `Page servie depuis ${INDEX}` : '[!] index.html introuvable : envoie le dossier public/ avec le reste des fichiers.');
server.listen(PORT, '0.0.0.0', () => console.log(`Répertoire des builds sur le port ${PORT}`));
