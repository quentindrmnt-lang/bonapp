const crypto = require('crypto');
const { ChannelType, AttachmentBuilder, EmbedBuilder, escapeMarkdown } = require('discord.js');
const { loadData, saveData } = require('./data');
const T = require('./tickets');
const parrainage = require('./parrainage');
const reviews = require('./reviews');

/* ================= Nettoyage des textes saisis sur le site ================= */

// Une seule ligne, sans caractères de contrôle, longueur limitée
function clean(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

// Empêche le markdown et les fausses mentions (@everyone, <@123>…) dans les messages Discord
function discordSafe(value) {
  return escapeMarkdown(String(value)).replace(/[<>@#]/g, (c) => c + '\u200b');
}

/* ================= Identité d'un client du site (sans compte) ================= */
/* Le client est reconnu par son moyen de contact : "06 12 34 56 78" et "+33 6 12 34 56 78" = même client. */

function normalizeContact(raw) {
  const s = String(raw).trim().toLowerCase();
  const digits = s.replace(/\D/g, '');
  if (/^[+\d()\s.\-]+$/.test(s) && digits.length >= 8) {
    let d = digits;
    if (d.startsWith('0033')) d = d.slice(4);
    else if (d.startsWith('33') && d.length >= 11) d = d.slice(2);
    return 'tel:' + d.replace(/^0+/, '');
  }
  return 'id:' + s.replace(/\s+/g, '').replace(/^@/, '');
}

function customerIdFromContact(contact) {
  return 'web:' + crypto.createHash('sha256').update(normalizeContact(contact)).digest('hex').slice(0, 20);
}

/* ================= Accès aux commandes ================= */

const TOKEN_RE = /^[A-Za-z0-9_-]{24}$/;

function findOrder(guildId, token) {
  if (!TOKEN_RE.test(String(token))) return null;
  const data = loadData();
  const order = data[guildId]?.webOrders?.[token];
  if (!order) return null;
  const state = data[guildId]?.tickets?.[order.channelId];
  if (!state) return null;
  return { order, state };
}

function openOrderOf(guildId, customerId) {
  const tickets = loadData()[guildId]?.tickets ?? {};
  return Object.values(tickets).some((t) => t.ownerId === customerId && t.status === 'open' && !t.reviewed);
}

/** Statut affiché au client : pending → claimed → tracking → done (ou closed). */
function getOrderStatus(guildId, token) {
  const found = findOrder(guildId, token);
  if (!found) return null;
  const { order, state } = found;

  let status = 'pending';
  if (state.reviewed) status = 'done';
  else if (state.tracking && state.trackingUrl) status = 'tracking';
  else if (state.status === 'closed') status = 'closed';
  else if (state.claimed) status = 'claimed';

  return {
    id: String(token).replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase(),
    status,
    createdAt: order.createdAt,
    name: state.web?.name ?? '',
    price: state.price,
    address: state.address,
    freeFees: !!state.hadFreeFees,
    trackingUrl: status === 'tracking' ? state.trackingUrl : null,
    canReview: !!(state.tracking && state.trackingUrl) && !state.reviewed,
  };
}

/* ================= Création d'une commande ================= */

const fail = (error, status = 400) => ({ ok: false, error, status });

// Verrou en mémoire : empêche deux commandes simultanées du même client ou sur le même code
const creating = new Set();

async function createOrder(guild, input, meta = {}) {
  const ipHash = parrainage.hashIp(guild.id, meta.ip);
  const keys = [];
  try {
    return await createOrderLocked(guild, input, ipHash, keys, meta);
  } finally {
    for (const k of keys) creating.delete(k);
  }
}

function lock(keys, key) {
  if (creating.has(key)) return false;
  creating.add(key);
  keys.push(key);
  return true;
}

async function createOrderLocked(guild, input, ipHash, keys, meta = {}) {
  const config = T.getConfig(guild.id);
  const cat = T.getCategory(config, 'mcdo');
  const category = cat ? guild.channels.cache.get(cat.id) : null;
  const support = config ? guild.roles.cache.get(config.supportRoleId) : null;
  if (!T.configComplete(config) || category?.type !== ChannelType.GuildCategory || !support) {
    return fail('Les commandes sont momentanément indisponibles. Réessaie un peu plus tard.', 503);
  }

  const name = clean(input.name, 40);
  const contact = clean(input.contact, 100);
  const address = clean(input.address, 300);
  const referralRaw = clean(input.referralCode, 20);

  if (name.length < 2) return fail('Indique ton prénom ou ton pseudo (2 caractères minimum).');
  if (contact.length < 5) return fail('Indique un moyen de te joindre (téléphone, email, Snapchat…).');
  if (address.length < 10) return fail('Indique ton adresse de livraison complète (numéro, rue, code postal, ville).');

  let price;
  try {
    price = T.parsePrice(String(input.price ?? ''));
  } catch (err) {
    return fail(err.message);
  }

  const discountPercent = meta.booster === true ? 55 : 50;
  const finalPrice = Math.round(price * (1 - discountPercent / 100) * 100) / 100;
  const customerId = customerIdFromContact(contact);

  if (!lock(keys, 'c:' + customerId)) return fail('Ta commande est déjà en cours d\'envoi. Patiente quelques secondes.', 429);

  if (openOrderOf(guild.id, customerId)) {
    return fail('Tu as déjà une commande en cours. Termine-la avant d\'en passer une nouvelle.', 409);
  }

  // 1 adresse = 1 commande / 30 jours (même règle que sur Discord)
  const used = T.findUsedAddress(guild.id, address);
  if (used) {
    const days = Math.max(1, Math.ceil((30 * 86400000 - (Date.now() - used.usedAt)) / 86400000));
    return fail(`Cette adresse a déjà été utilisée récemment. Réutilisation possible dans ${days} jour(s).`, 409);
  }

  // Parrainage : vérifié AVANT de créer quoi que ce soit
  let referral = null;
  if (referralRaw) {
    const check = await parrainage.validateCode(guild, null, customerId, referralRaw, { address, ipHash });
    if (!check.ok) return fail(check.error.replace(/\*\*/g, '').replace(/^❌\s*/, ''));
    if (!lock(keys, 'p:' + check.parrainId)) return fail('Réessaie dans quelques secondes.', 429);
    referral = { code: check.code, parrainId: check.parrainId };
  }

  const catRole = cat.roleId ? guild.roles.cache.get(cat.roleId) : null;
  const slug = T.slugify(name) || 'client';

  let channel;
  try {
    channel = await guild.channels.create({
      name: `${T.formatAmount(price)}e-${slug}-web`,
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites: T.openOverwrites(guild, customerId, support.id, guild.client.user.id, catRole?.id ?? null),
      topic: `Commande depuis le site — ${name}`,
      reason: 'Commande passée depuis le site',
    });
  } catch (err) {
    console.error('[WEB] Création du salon impossible :', err);
    return fail('Impossible de créer ta commande pour le moment. Réessaie dans quelques minutes.', 503);
  }

  parrainage.recordIp(guild.id, customerId, ipHash);

  let freeFees = false;
  if (referral) {
    await parrainage.applyReferral(guild, customerId, referral.parrainId, referral.code, channel.id);
    freeFees = true;
  } else if (parrainage.getCredits(guild.id, customerId) > 0) {
    freeFees = true;
  }

  const token = crypto.randomBytes(18).toString('base64url');

  T.setState(guild.id, channel.id, {
    status: 'open',
    source: 'web',
    orderToken: token,
    ownerId: customerId,
    kind: 'mcdo',
    isMcdo: true,
    claimed: false,
    cookId: null,
    tracking: false,
    trackingUrl: null,
    reviewed: false,
    price,
    discountPercent,
    finalPrice,
    discordUserId: meta.booster === true ? String(meta.discordUserId || '') : null,
    address,
    awaitingScreenshot: false,
    freeFees,
    hadFreeFees: freeFees,
    referral: referral ? { parrainId: referral.parrainId, code: referral.code } : null,
    web: { name, contact },
  });

  const data = loadData();
  data[guild.id] ??= {};
  data[guild.id].webOrders ??= {};
  data[guild.id].webOrders[token] = { channelId: channel.id, customerId, createdAt: Date.now() };
  saveData(data);

  T.recordUsedAddress(guild.id, address, customerId);

  try {
    const embed = T.ticketEmbed('mcdo', null, cat, {
      price,
      discountPercent,
      finalPrice,
      address: discordSafe(address),
      freeFees,
      parrainId: referral?.parrainId,
      web: { name: discordSafe(name), contact: discordSafe(contact) },
    });
    await channel.send({
      content: catRole ? `${catRole}` : undefined,
      embeds: [embed],
      components: [T.ticketButtons()],
      allowedMentions: { parse: [], roles: catRole ? [catRole.id] : [] },
    });
    await channel.send({
      content:
        '🌐 **Commande passée depuis le site.** Le client n\'a pas accès à ce salon : contacte-le avec le moyen indiqué ci-dessus.\n' +
        'Quand tu colles le **lien de suivi Uber** ici, il est transmis automatiquement au client sur le site.',
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    console.error('[WEB] Commande créée mais message d\'accueil non envoyé :', err);
  }

  return { ok: true, token };
}

/* ================= Avis déposé depuis le site ================= */

const reviewing = new Set(); // évite deux envois simultanés pour la même commande

async function submitReview(guild, token, { rating, comment, image }) {
  const found = findOrder(guild.id, token);
  if (!found) return fail('Commande introuvable.', 404);
  const { state } = found;
  const channelId = found.order.channelId;

  if (state.reviewed) return fail('Ton avis a déjà été enregistré pour cette commande.', 409);
  if (!state.tracking || !state.trackingUrl) {
    return fail('Tu pourras laisser ton avis quand la livraison aura démarré.', 409);
  }

  const note = Number(rating);
  if (!Number.isInteger(note) || note < 1 || note > 5) return fail('Choisis une note de 1 à 5.');

  const text = clean(comment, 300);
  const ext = reviews.detectImage(image);
  if (!ext) return fail('Ajoute une photo de ta commande (PNG ou JPEG).');
  if (image.length > reviews.MAX_IMAGE_BYTES) return fail('Photo trop lourde (8 Mo maximum).', 413);

  const config = T.getConfig(guild.id);
  const destination = guild.channels.cache.get(config?.avisChannelId);
  if (!destination) return fail("Impossible de publier ton avis pour l'instant. Réessaie plus tard.", 503);

  if (reviewing.has(token)) return fail('Ton avis est en cours d\'envoi.', 409);
  reviewing.add(token);

  try {
    const filename = `avis.${ext === 'png' ? 'png' : 'jpg'}`;
    const embed = new EmbedBuilder()
      .setTitle('⭐ Avis client')
      .setColor(T.COLOR)
      .addFields(
        { name: 'Client', value: `${discordSafe(state.web.name)} *(via le site)*`, inline: true },
        { name: 'Note', value: `${T.stars(note)} (${note}/5)`, inline: true }
      )
      .setImage(`attachment://${filename}`)
      .setFooter({ text: `Avis du ticket ${channelId}` });

    if (state.cookId) embed.addFields({ name: 'Cuistot', value: `<@${state.cookId}>`, inline: true });
    if (text) embed.addFields({ name: '💬 Commentaire', value: discordSafe(text) });
    if (state.cookId) embed.addFields({ name: '🍟 Merci !', value: `Merci <@${state.cookId}> !` });

    let published;
    try {
      published = await destination.send({
        embeds: [embed],
        files: [new AttachmentBuilder(image, { name: filename })],
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      console.error('[WEB] Publication de l\'avis impossible :', err);
      return fail("Impossible de publier ton avis pour l'instant. Réessaie plus tard.", 503);
    }

    // À partir d'ici l'avis est publié : on le marque tout de suite pour éviter un doublon
    T.setState(guild.id, channelId, { reviewed: true });

    const cdnUrl = published.attachments?.first?.()?.url ?? published.embeds?.[0]?.image?.url ?? null;
    T.setConfig(guild.id, {
      lastReview: {
        clientName: discordSafe(state.web.name),
        cookId: state.cookId ?? null,
        kind: 'mcdo',
        rating: note,
        comment: text ? discordSafe(text) : null,
        imageUrl: cdnUrl,
        jumpUrl: published.url,
        publishedAt: Date.now(),
      },
    });

    try {
      reviews.addReview(guild.id, {
        name: state.web.name,
        rating: note,
        comment: text,
        photo: reviews.saveImage(image),
        source: 'web',
        kind: 'mcdo',
      });
    } catch (err) {
      console.error('[WEB] Avis publié mais non enregistré sur le site :', err.message);
    }

    await T.updatePanelMessage(guild);

    if (state.freeFees) {
      await parrainage.consumeFreeFees(guild, state.ownerId);
      T.setState(guild.id, channelId, { freeFees: false });
    }

    // Commande du filleul réellement livrée et notée : le parrain est récompensé maintenant
    await parrainage.rewardParrain(guild, channelId).catch((err) => console.error('[PARRAINAGE] Récompense impossible :', err.message));

    // Archivage du salon (transcript inclus)
    try {
      const channel = await guild.channels.fetch(channelId);
      if (channel && state.status === 'open') {
        await T.archiveTicket(channel, T.getState(guild.id, channelId), 'Archivage automatique après avis (site)', { reviewed: true });
      }
    } catch (err) {
      console.error('[WEB] Avis publié, archivage incomplet :', err.message);
    }

    return { ok: true };
  } finally {
    reviewing.delete(token);
  }
}

/* ================= Code de parrainage d'un client du site ================= */

function getWebCode(guildId, contactRaw, meta = {}) {
  const contact = clean(contactRaw, 100);
  if (contact.length < 5) return fail('Indique le moyen de contact utilisé pour tes commandes (téléphone, email…).');
  const id = customerIdFromContact(contact);
  const code = parrainage.getOrCreateCode(guildId, id);
  // On retient d'où le parrain a demandé son code : un "filleul" sur la même connexion sera refusé
  parrainage.recordIp(guildId, id, parrainage.hashIp(guildId, meta.ip));
  return { ok: true, code: parrainage.formatCode(code), credits: parrainage.getCredits(guildId, id) };
}

/** Nombre de livraisons offertes disponibles pour ce moyen de contact (affiché avant de commander). */
function getWebCredits(guildId, contactRaw) {
  const contact = clean(contactRaw, 100);
  if (contact.length < 5) return 0;
  return parrainage.getCredits(guildId, customerIdFromContact(contact));
}

module.exports = {
  getWebCredits,
  clean,
  discordSafe,
  normalizeContact,
  customerIdFromContact,
  getOrderStatus,
  createOrder,
  submitReview,
  getWebCode,
};
