const http = require('http');
const fs = require('fs');
const path = require('path');
const { getConfig, configComplete } = require('../utils/tickets');
const webOrders = require('../utils/webOrders');
const reviews = require('../utils/reviews');

const PUBLIC_DIR = path.join(__dirname, 'public');

const PAGES = {
  '/': 'index.html',
  '/commander': 'commander.html',
  '/commande': 'commande.html',
  '/parrainage': 'parrainage.html',
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

/* ================= Limitation du nombre de requêtes (par adresse IP) ================= */

const hits = new Map();
function allow(ip, bucket, max, windowMs) {
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || now > entry.reset) {
    hits.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  entry.count++;
  return entry.count <= max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
}, 60_000).unref();

const HOUR = 3_600_000;
const MINUTE = 60_000;

// Railway place l'appli derrière son proxy : sans ça, tous les visiteurs auraient la même adresse
// (celle du proxy) → limites de commandes partagées par tout le monde et parrainages refusés à tort.
const ON_RAILWAY = !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_ENVIRONMENT);

function clientIp(req) {
  // Cloudflare devant le site : mets TRUST_PROXY=1 dans les variables pour lire la vraie adresse
  if (process.env.TRUST_PROXY === '1') {
    const cf = req.headers['cf-connecting-ip'];
    if (cf) return String(cf).trim();
    const real = req.headers['x-real-ip'];
    if (real) return String(real).trim();
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
  }
  // Railway : son proxy écrit l'adresse du visiteur dans X-Real-IP (et écrase celle envoyée par le client)
  if (ON_RAILWAY) {
    const real = req.headers['x-real-ip'];
    if (real) return String(real).trim();
  }
  return req.socket.remoteAddress || 'inconnu';
}

/* ================= Réponses ================= */

function baseHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': CSP,
    ...extra,
  };
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, baseHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }));
  res.end(body);
}

function sendFile(res, file, cache) {
  fs.readFile(file, (err, buf) => {
    if (err) return sendNotFound(res, false);
    res.writeHead(200, baseHeaders({ 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': cache }));
    res.end(buf);
  });
}

function sendNotFound(res, isApi) {
  if (isApi) return sendJson(res, 404, { error: 'Introuvable.' });
  res.writeHead(404, baseHeaders({ 'Content-Type': 'text/html; charset=utf-8' }));
  res.end(
    '<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<link rel="stylesheet" href="/style.css"><title>Page introuvable — Bonap</title>' +
      '<body><main class="page"><div class="wrap wrap-narrow"><div class="card panel">' +
      '<h2>Oups, cette page n\'existe pas.</h2><p>Le lien est peut-être incomplet.</p>' +
      '<a class="btn" href="/">Retour à l\'accueil</a></div></div></main></body></html>'
  );
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) return reject(Object.assign(new Error('Trop volumineux.'), { status: 413 }));
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) tooBig = true;
      else chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) return reject(Object.assign(new Error('Trop volumineux.'), { status: 413 }));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('Requête invalide.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/* ================= Serveur ================= */

function resolveGuild(client) {
  if (process.env.GUILD_ID) return client.guilds.cache.get(process.env.GUILD_ID) ?? null;
  for (const g of client.guilds.cache.values()) {
    if (configComplete(getConfig(g.id))) return g;
  }
  return null;
}

function createHandler(client) {
  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const ip = clientIp(req);
    const isApi = pathname.startsWith('/api/');

    try {
      /* ----- Fichiers du site ----- */
      if (req.method === 'GET' && PAGES[pathname]) return sendFile(res, path.join(PUBLIC_DIR, PAGES[pathname]), 'no-cache');

      if (req.method === 'GET' && /^\/[a-z0-9._-]+\.(css|js|svg|gif|png|jpg|jpeg|webp)$/i.test(pathname)) {
        const file = path.join(PUBLIC_DIR, pathname.slice(1));
        if (fs.existsSync(file)) return sendFile(res, file, 'no-cache');
        return sendNotFound(res, false);
      }

      /* ----- Photos des avis ----- */
      const img = pathname.match(/^\/avis-img\/([a-f0-9]{24}\.(?:png|jpg))$/);
      if (req.method === 'GET' && img) {
        const file = reviews.imagePath(img[1]);
        if (file && fs.existsSync(file)) return sendFile(res, file, 'public, max-age=31536000, immutable');
        return sendNotFound(res, false);
      }

      if (!isApi) return sendNotFound(res, false);

      /* ----- API ----- */
      const guild = resolveGuild(client);
      if (!guild) return sendJson(res, 503, { error: 'Le site est momentanément indisponible.' });

      if (req.method === 'GET' && pathname === '/api/reviews') {
        if (!allow(ip, 'reviews', 120, MINUTE)) return sendJson(res, 429, { error: 'Trop de requêtes.' });
        return sendJson(res, 200, { reviews: reviews.listReviews(guild.id, 12) });
      }

      const order = pathname.match(/^\/api\/orders\/([A-Za-z0-9_-]{24})$/);
      if (req.method === 'GET' && order) {
        if (!allow(ip, 'status', 120, MINUTE)) return sendJson(res, 429, { error: 'Trop de requêtes.' });
        const status = webOrders.getOrderStatus(guild.id, order[1]);
        return status ? sendJson(res, 200, status) : sendJson(res, 404, { error: 'Commande introuvable.' });
      }

      if (req.method === 'POST' && pathname === '/api/orders') {
        if (!allow(ip, 'order', 5, HOUR)) return sendJson(res, 429, { error: 'Trop de commandes depuis cette connexion. Réessaie plus tard.' });
        const body = await readJson(req, 20_000);
        if (body.website) return sendJson(res, 400, { error: 'Requête invalide.' }); // champ piège pour les robots
        const result = await webOrders.createOrder(guild, body, { ip });
        return result.ok ? sendJson(res, 201, { token: result.token }) : sendJson(res, result.status, { error: result.error });
      }

      const review = pathname.match(/^\/api\/orders\/([A-Za-z0-9_-]{24})\/review$/);
      if (req.method === 'POST' && review) {
        if (!allow(ip, 'review', 6, HOUR)) return sendJson(res, 429, { error: 'Trop d\'envois depuis cette connexion. Réessaie plus tard.' });
        const body = await readJson(req, 12 * 1024 * 1024);
        const b64 = String(body.image ?? '').replace(/^data:[^;]+;base64,/, '');
        const image = Buffer.from(b64, 'base64');
        const result = await webOrders.submitReview(guild, review[1], { rating: body.rating, comment: body.comment, image });
        return result.ok ? sendJson(res, 200, { ok: true }) : sendJson(res, result.status, { error: result.error });
      }

      if (req.method === 'POST' && pathname === '/api/code') {
        if (!allow(ip, 'code', 15, HOUR)) return sendJson(res, 429, { error: 'Trop de demandes. Réessaie plus tard.' });
        const body = await readJson(req, 5_000);
        const result = webOrders.getWebCode(guild.id, body.contact, { ip });
        return result.ok ? sendJson(res, 200, { code: result.code, credits: result.credits }) : sendJson(res, result.status, { error: result.error });
      }

      if (req.method === 'POST' && pathname === '/api/credits') {
        if (!allow(ip, 'credits', 30, HOUR)) return sendJson(res, 429, { error: 'Trop de demandes. Réessaie plus tard.' });
        const body = await readJson(req, 5_000);
        return sendJson(res, 200, { credits: webOrders.getWebCredits(guild.id, body.contact) });
      }

      return sendNotFound(res, true);
    } catch (err) {
      if (err.status) {
        res.setHeader('Connection', 'close');
        return sendJson(res, err.status, { error: err.message });
      }
      console.error('[WEB] Erreur :', err);
      return sendJson(res, 500, { error: 'Une erreur est survenue. Réessaie dans un instant.' });
    }
  };
}

function startWebServer(client) {
  const port = Number(process.env.WEB_PORT || process.env.SERVER_PORT || process.env.PORT || 3000);
  const server = http.createServer(createHandler(client));
  server.requestTimeout = 60_000;
  server.headersTimeout = 20_000;
  server.on('error', (err) => console.error(`[WEB] Impossible de démarrer le site sur le port ${port} :`, err.message));
  server.listen(port, '0.0.0.0', () => {
    console.log(`[WEB] Site disponible sur le port ${port}`);
    const mode = process.env.TRUST_PROXY === '1' ? 'proxy (TRUST_PROXY=1)' : ON_RAILWAY ? 'Railway (X-Real-IP)' : 'connexion directe';
    console.log(`[WEB] Adresse des visiteurs lue via : ${mode}`);
  });
  return server;
}

module.exports = { startWebServer, createHandler, clientIp };
