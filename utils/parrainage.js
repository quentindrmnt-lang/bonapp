const crypto = require('crypto');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const { loadData, saveData } = require('./data');

/* ================= Réglages du serveur ================= */

const PARRAINAGE_CHANNEL_ID = '1568961208265084960'; // salon du menu de parrainage
const ROLE_FRAIS_OFFERTS_ID = '1568961898379214978'; // rôle "Frais Offert"
const ROLE_CLIENT_ID = '1543628268228448256'; // rôle "Client" (a déjà commandé)

const COLOR = 0x363636;
const CODE_LENGTH = 8;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans I, L, O, 0, 1 (confusions)

/* ================= Règles anti-abus ================= */

const DAY = 24 * 60 * 60 * 1000;
const MAX_FILLEULS_PAR_PERIODE = 3; // un code ne peut parrainer que 3 personnes…
const PERIODE_MS = 30 * DAY; //        …par période de 30 jours
const MAX_CREDITS = 3; //               jamais plus de 3 livraisons offertes en stock
const AGE_MIN_COMPTE_MS = 30 * DAY; //  compte Discord du filleul : 30 jours minimum
const IP_TTL_MS = 90 * DAY; //          on garde les connexions d'un client 90 jours

// Les clients du site (sans Discord) ont un identifiant de la forme web:xxxx
const isWebId = (id) => String(id).startsWith('web:');

/* ================= Stockage ================= */
/*
  data[guildId].referral = {
    codes:    { CODE: userId }          ← code → propriétaire
    users:    { userId: CODE }          ← propriétaire → son code unique
    credits:  { userId: n }             ← nombre de commandes avec frais offerts en attente
    referred: { filleulId: { parrainId, code, at } }   ← qui a déjà utilisé un code (une seule fois)
    history:  [{ parrainId, filleulId, channelId, at, rewarded }]  ← chaque parrainage
    ips:      { userId: [{ h, at }] }   ← empreintes (hachées) des connexions des clients du site
    salt:     "…"                       ← sel aléatoire pour hacher les adresses IP
  }
*/

function getStore(data, guildId) {
  data[guildId] ??= {};
  data[guildId].referral ??= {};
  const r = data[guildId].referral;
  r.codes ??= {};
  r.users ??= {};
  r.credits ??= {};
  r.referred ??= {};
  r.history ??= [];
  r.ips ??= {};
  return r;
}

/* ================= Empreintes anti-triche ================= */

/** Hache une adresse IP (on ne stocke jamais l'IP en clair). */
function hashIp(guildId, ip) {
  if (!ip || ip === 'inconnu') return null;
  const data = loadData();
  const store = getStore(data, guildId);
  if (!store.salt) {
    store.salt = crypto.randomBytes(16).toString('hex');
    saveData(data);
  }
  return crypto.createHash('sha256').update(store.salt + '|' + String(ip)).digest('hex').slice(0, 24);
}

/** Retient qu'un client du site s'est connecté depuis cette IP (demande de code, commande). */
function recordIp(guildId, userId, ipHash) {
  if (!ipHash) return;
  const data = loadData();
  const store = getStore(data, guildId);
  const now = Date.now();
  const list = (store.ips[userId] ?? []).filter((e) => now - e.at < IP_TTL_MS && e.h !== ipHash);
  list.unshift({ h: ipHash, at: now });
  store.ips[userId] = list.slice(0, 10);
  saveData(data);
}

/**
 * "Cœur" d'une adresse : sans appartement, étage, bâtiment, digicode…
 * "12 rue X, appt 3, 75001 Paris" et "12 rue X 75001 Paris" donnent la même chose.
 */
function addressCore(raw) {
  const s = String(raw || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(
      /\b(appartement|appart|appt|app|apt|batiment|bat|bt|etage|etg|escalier|esc|porte|digicode|code|interphone|interph|residence|res|chez|c\/o)\b\.?\s*[a-z0-9]{0,6}\b/g,
      ' '
    )
    .replace(/\b\d{1,2}\s*(er|e|eme|ème)\b/g, ' '); // "3e", "2ème" (étage)
  return require('./tickets').normalizeAddress(s);
}

/** Cette adresse a-t-elle déjà reçu une commande Mcdo+ (n'importe quel compte, n'importe quand) ? */
function addressAlreadyOrdered(guildId, address) {
  const core = addressCore(address);
  if (!core || core.length < 8) return false;
  const tickets = loadData()[guildId]?.tickets ?? {};
  return Object.values(tickets).some((t) => (t.isMcdo || t.kind === 'mcdo') && t.address && addressCore(t.address) === core);
}

/** Le client a-t-il déjà ouvert une commande Mcdo+, même non terminée ? */
function hasAnyOrder(guildId, userId) {
  const tickets = loadData()[guildId]?.tickets ?? {};
  return Object.values(tickets).some((t) => t.ownerId === userId && (t.isMcdo || t.kind === 'mcdo'));
}

/** Parrainages de ce parrain sur la période qui comptent (récompensés ou commande encore en cours). */
function recentReferrals(data, guildId, parrainId) {
  const store = getStore(data, guildId);
  const tickets = data[guildId]?.tickets ?? {};
  const since = Date.now() - PERIODE_MS;
  return store.history.filter(
    (e) => e.parrainId === parrainId && e.at >= since && (e.rewarded || tickets[e.channelId]?.status === 'open')
  ).length;
}

/* ================= Codes ================= */

function generateCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return code;
}

function normalizeCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function formatCode(code) {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Retourne le code unique de l'utilisateur (le crée au premier appel, puis toujours le même). */
function getOrCreateCode(guildId, userId) {
  const data = loadData();
  const store = getStore(data, guildId);
  if (store.users[userId]) return store.users[userId];

  let code;
  do {
    code = generateCode();
  } while (store.codes[code]);

  store.codes[code] = userId;
  store.users[userId] = code;
  saveData(data);
  return code;
}

/* ================= Crédits "frais offerts" ================= */

function getCredits(guildId, userId) {
  return loadData()[guildId]?.referral?.credits?.[userId] ?? 0;
}

/** L'utilisateur a-t-il déjà une commande Mcdo+ terminée (avis publié) sur ce serveur ? */
function hasPlacedOrder(guildId, userId) {
  const tickets = loadData()[guildId]?.tickets ?? {};
  return Object.values(tickets).some(
    (t) => t.ownerId === userId && (t.isMcdo || t.kind === 'mcdo') && t.reviewed
  );
}

/** Ajoute / retire le rôle "Frais Offert" selon les crédits restants. */
async function syncRole(guild, userId) {
  if (isWebId(userId)) return; // pas de rôle Discord pour un client du site
  try {
    const member = await guild.members.fetch(userId);
    const hasRole = member.roles.cache.has(ROLE_FRAIS_OFFERTS_ID);
    if (getCredits(guild.id, userId) > 0) {
      if (!hasRole) await member.roles.add(ROLE_FRAIS_OFFERTS_ID, 'Parrainage : frais de livraison offerts');
    } else if (hasRole) {
      await member.roles.remove(ROLE_FRAIS_OFFERTS_ID, 'Parrainage : frais offerts utilisés');
    }
  } catch (err) {
    console.error(`[PARRAINAGE] Impossible de mettre à jour le rôle de ${userId} :`, err.message);
  }
}

/* ================= Validation d'un code ================= */

/**
 * Vérifie qu'un code peut être utilisé par ce membre.
 * Retourne { ok: true, code, parrainId } ou { ok: false, error }.
 */
async function validateCode(guild, member, userId, rawCode, { address = null, ipHash = null } = {}) {
  const code = normalizeCode(rawCode);
  const data = loadData();
  const store = getStore(data, guild.id);

  const parrainId = code.length === CODE_LENGTH ? store.codes[code] : null;
  if (!parrainId) {
    return { ok: false, error: "❌ Ce code de parrainage n'existe pas. Vérifie-le, ou laisse le champ vide pour commander sans parrainage." };
  }
  if (parrainId === userId) {
    return { ok: false, error: '❌ Tu ne peux pas utiliser ton propre code de parrainage.' };
  }
  if (store.referred[userId]) {
    return { ok: false, error: '❌ Tu as déjà utilisé un code de parrainage. Il ne peut être utilisé qu\'une seule fois.' };
  }

  const isClient = member?.roles?.cache?.has(ROLE_CLIENT_ID) || hasPlacedOrder(guild.id, userId) || hasAnyOrder(guild.id, userId);
  if (isClient) {
    return {
      ok: false,
      error:
        '❌ Le parrainage est réservé aux personnes qui n\'ont **jamais commandé** de Mcdo+ sur le serveur.\n' +
        'Tu peux rouvrir le formulaire **sans code** pour passer commande.',
    };
  }

  // Anti-multi-comptes : une adresse déjà livrée n'est pas un nouveau client, peu importe le compte/contact
  if (address && addressAlreadyOrdered(guild.id, address)) {
    return {
      ok: false,
      error: '❌ Cette adresse a déjà été livrée par le passé : le parrainage est réservé aux **nouveaux clients**. Commande sans code.',
    };
  }

  // Anti-auto-parrainage : même connexion internet que le parrain
  // (désactivable avec REFERRAL_IP_CHECK=0 si l'hébergeur ne donne pas la vraie adresse des visiteurs)
  if (ipHash && process.env.REFERRAL_IP_CHECK !== '0' && (store.ips[parrainId] ?? []).some((e) => e.h === ipHash && Date.now() - e.at < IP_TTL_MS)) {
    return {
      ok: false,
      error: '❌ Ce code ne peut pas être utilisé depuis la même connexion que son propriétaire. Le parrainage sert à faire venir une **autre personne**.',
    };
  }

  // Comptes Discord tout neufs (comptes secondaires)
  const createdAt = member?.user?.createdTimestamp;
  if (createdAt && Date.now() - createdAt < AGE_MIN_COMPTE_MS) {
    return { ok: false, error: '❌ Ton compte Discord est trop récent pour utiliser un code de parrainage. Commande sans code.' };
  }

  // Un code ne peut pas être distribué à l'infini
  if (recentReferrals(data, guild.id, parrainId) >= MAX_FILLEULS_PAR_PERIODE) {
    return {
      ok: false,
      error: `❌ Ce code a atteint sa limite de ${MAX_FILLEULS_PAR_PERIODE} parrainages sur 30 jours. Commande sans code, ou réessaie plus tard.`,
    };
  }

  if (!isWebId(parrainId)) {
    try {
      await guild.members.fetch(parrainId);
    } catch {
      return { ok: false, error: "❌ Ce code n'est plus valide (son propriétaire a quitté le serveur)." };
    }
  }

  return { ok: true, code, parrainId };
}

/* ================= Application / consommation ================= */

/**
 * Enregistre le parrainage.
 * - Le filleul a ses frais offerts tout de suite (sur cette commande).
 * - Le parrain n'est récompensé QUE quand la commande du filleul est réellement livrée et notée
 *   (voir rewardParrain) : une fausse commande jamais livrée ne lui rapporte rien.
 */
async function applyReferral(guild, filleulId, parrainId, code, channelId = null) {
  const data = loadData();
  const store = getStore(data, guild.id);
  const now = Date.now();
  store.referred[filleulId] = { parrainId, code, at: now, channelId };
  store.credits[filleulId] = Math.min(MAX_CREDITS, (store.credits[filleulId] ?? 0) + 1);
  store.history.push({ parrainId, filleulId, channelId, at: now, rewarded: false });
  // On ne garde pas l'historique indéfiniment
  store.history = store.history.filter((e) => now - e.at < 180 * DAY);
  saveData(data);

  await syncRole(guild, filleulId);
}

/**
 * La commande du filleul (salon channelId) est terminée avec avis : on crédite le parrain.
 * Sans effet si ce salon n'était pas un parrainage ou s'il a déjà été récompensé.
 */
async function rewardParrain(guild, channelId) {
  const data = loadData();
  const store = getStore(data, guild.id);
  const entry = store.history.find((e) => e.channelId === channelId && !e.rewarded);
  if (!entry) return null;

  entry.rewarded = true;
  entry.rewardedAt = Date.now();
  store.credits[entry.parrainId] = Math.min(MAX_CREDITS, (store.credits[entry.parrainId] ?? 0) + 1);
  saveData(data);

  await syncRole(guild, entry.parrainId);
  return entry.parrainId;
}

/** Une commande avec frais offerts vient d'être terminée (avis publié) : on retire 1 crédit. */
async function consumeFreeFees(guild, userId) {
  const data = loadData();
  const store = getStore(data, guild.id);
  const left = Math.max(0, (store.credits[userId] ?? 0) - 1);
  if (left > 0) store.credits[userId] = left;
  else delete store.credits[userId];
  saveData(data);

  await syncRole(guild, userId);
  return left;
}

/* ================= Menu de parrainage (embed + bouton) ================= */

function parrainagePanel() {
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('🎁 Parrainage Mcdo+')
    .setDescription(
      'Parraine une personne et **profitez tous les deux** des frais de livraison offerts !\n\n' +
        '**Comment ça marche ?**\n' +
        '1️⃣ Clique sur le bouton ci-dessous pour obtenir ton code unique.\n' +
        "2️⃣ Envoie-le à quelqu'un qui n'a **jamais commandé** de Mcdo+ sur le serveur.\n" +
        '3️⃣ Cette personne le saisit dans le formulaire en ouvrant son ticket Mcdo+ : **ses frais sont offerts tout de suite**.\n' +
        `4️⃣ Dès que sa commande est livrée et son avis publié, tu reçois à ton tour le rôle <@&${ROLE_FRAIS_OFFERTS_ID}>.\n\n` +
        '**À savoir**\n' +
        '• Le code ne fonctionne pas sur une personne déjà cliente, ni sur une adresse déjà livrée.\n' +
        `• ${MAX_FILLEULS_PAR_PERIODE} parrainages maximum tous les 30 jours, ${MAX_CREDITS} livraisons offertes maximum en réserve.\n` +
        '• Une fois ta commande passée et ton avis publié, les frais offerts sont utilisés : ' +
        'il faudra parrainer une nouvelle personne.'
    );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('parrainage:get_code')
      .setLabel('Obtenir mon code')
      .setEmoji('🎁')
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row] };
}

module.exports = {
  PARRAINAGE_CHANNEL_ID,
  ROLE_FRAIS_OFFERTS_ID,
  ROLE_CLIENT_ID,
  isWebId,
  normalizeCode,
  formatCode,
  getOrCreateCode,
  getCredits,
  hasPlacedOrder,
  syncRole,
  validateCode,
  applyReferral,
  rewardParrain,
  consumeFreeFees,
  hashIp,
  recordIp,
  addressCore,
  addressAlreadyOrdered,
  MAX_FILLEULS_PAR_PERIODE,
  MAX_CREDITS,
  parrainagePanel,
};
