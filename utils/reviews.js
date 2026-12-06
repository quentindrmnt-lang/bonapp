const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadData, saveData } = require('./data');

/*
  Avis affichés sur le site.
  Les photos sont copiées sur le disque du bot (dossier data/avis) : les liens d'images Discord
  expirent au bout de quelques heures, donc on ne peut pas s'en servir sur un site.
*/

const IMG_DIR = path.join(__dirname, '..', 'data', 'avis');
const MAX_KEPT = 60;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Détecte le vrai type d'une image avec ses premiers octets ('png' | 'jpg' | null). */
function detectImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.subarray(0, 8).equals(PNG_MAGIC)) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  return null;
}

function saveImage(buffer) {
  const ext = detectImage(buffer);
  if (!ext) throw new Error('Image invalide (PNG ou JPEG uniquement).');
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('Image trop lourde (8 Mo maximum).');
  fs.mkdirSync(IMG_DIR, { recursive: true });
  const name = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(IMG_DIR, name), buffer);
  return name;
}

async function downloadImage(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Téléchargement impossible (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new Error('Image trop lourde.');
  return buf;
}

/** Chemin sûr d'une image (null si le nom n'a pas exactement le format attendu). */
function imagePath(name) {
  if (!/^[a-f0-9]{24}\.(png|jpg)$/.test(String(name))) return null;
  return path.join(IMG_DIR, name);
}

function addReview(guildId, review) {
  const data = loadData();
  data[guildId] ??= {};
  data[guildId].reviews ??= [];
  data[guildId].reviews.unshift({
    id: crypto.randomBytes(6).toString('hex'),
    createdAt: Date.now(),
    ...review,
  });

  // On garde les MAX_KEPT plus récents et on supprime les photos des autres
  const dropped = data[guildId].reviews.splice(MAX_KEPT);
  saveData(data);
  for (const r of dropped) {
    const p = r.photo && imagePath(r.photo);
    if (p) fs.unlink(p, () => {});
  }
}

/** Avis visibles publiquement (aucune donnée privée). */
function listReviews(guildId, limit = 12) {
  const list = loadData()[guildId]?.reviews ?? [];
  return list.slice(0, limit).map((r) => ({
    name: r.name,
    rating: r.rating,
    comment: r.comment || '',
    createdAt: r.createdAt,
    photo: r.photo || null,
  }));
}

module.exports = { MAX_IMAGE_BYTES, detectImage, saveImage, downloadImage, imagePath, addReview, listReviews };
