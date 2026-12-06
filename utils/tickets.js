const {
  ChannelType,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  AttachmentBuilder,
} = require('discord.js');
const { loadData, saveData } = require('./data');
const parrainage = require('./parrainage');

const COLOR = 0x363636;

/* ================= Configuration par serveur ================= */

function getConfig(guildId) {
  return loadData()[guildId]?.ticketConfig ?? null;
}

function setConfig(guildId, partial) {
  const data = loadData();
  data[guildId] ??= {};
  data[guildId].ticketConfig = { ...data[guildId].ticketConfig, ...partial };
  saveData(data);
  return data[guildId].ticketConfig;
}

function configComplete(config) {
  return !!(
    config &&
    config.categories &&
    Object.keys(config.categories).length > 0 &&
    config.historyCategoryId &&
    config.supportRoleId &&
    config.avisChannelId
  );
}

/* ---------- Catégories ----------
   Format normal : categories[key] = { key, id, roleId, label, emoji, description, special }
   Ancien format (simple ID) : categories[key] = "123456789" → converti automatiquement. */

const LEGACY_DEFAULTS = {
  mcdo: { label: 'Commande McDo', emoji: '🍔', description: 'Passer une commande', special: 'mcdo' },
  aide: { label: 'Aide / Question', emoji: '💡', description: 'Contacter le support' },
  services: { label: 'Services', emoji: '🛠️', description: 'Demander un service' },
};

function normalizeCategory(key, raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    return {
      key,
      id: raw,
      roleId: null,
      ...(LEGACY_DEFAULTS[key] ?? { label: key, emoji: '🎫', description: 'Ouvre un ticket' }),
    };
  }
  return { key, ...raw };
}

function getCategory(config, key) {
  return normalizeCategory(key, config?.categories?.[key]);
}

function getCategoryId(config, key) {
  const cat = getCategory(config, key);
  return cat?.id ?? cat?.categoryId ?? null;
}

function listCategories(config) {
  if (!config?.categories) return [];
  return Object.entries(config.categories)
    .map(([key, raw]) => normalizeCategory(key, raw))
    .filter(Boolean);
}

// "<:nom:123>" → { id, name } (format accepté par les menus), sinon emoji unicode tel quel
function parseEmoji(emoji) {
  if (!emoji) return undefined;
  const m = /^<(a?):([A-Za-z0-9_]+):(\d+)>$/.exec(String(emoji).trim());
  if (m) return { id: m[3], name: m[2], animated: m[1] === 'a' };
  return emoji;
}

/* ================= État des tickets (par salon) ================= */

function getState(guildId, channelId) {
  return loadData()[guildId]?.tickets?.[channelId] ?? null;
}

function setState(guildId, channelId, partial) {
  const data = loadData();
  data[guildId] ??= {};
  data[guildId].tickets ??= {};
  data[guildId].tickets[channelId] = {
    ...data[guildId].tickets[channelId],
    ...partial,
  };
  saveData(data);
  return data[guildId].tickets[channelId];
}

function findOpenTicket(guild, config, ownerId, kind) {
  const categoryId = getCategoryId(config, kind);
  if (!categoryId) return null;

  for (const channel of guild.channels.cache.values()) {
    if (channel.parentId !== categoryId) continue;
    const state = getState(guild.id, channel.id);
    if (
      state &&
      state.status === 'open' &&
      state.ownerId === ownerId &&
      state.kind === kind
    ) {
      return channel;
    }
  }
  return null;
}

/* ================= Aides texte ================= */

function slugify(str) {
  return (str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

function formatAmount(price) {
  let s = price.toFixed(2);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s.replace('.', ',');
}

function parsePrice(raw) {
  let value = (raw || '').trim().replace(/€$/, '').trim().replace(',', '.');
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(value)) {
    throw new Error('Indique un prix valide, par exemple 32,50.');
  }
  const price = parseFloat(value);
  if (price <= 0) throw new Error('Le prix doit être supérieur à zéro.');
  return price;
}

/* ================= Adresses Mcdo+ (1x / 30 jours, tous comptes) ================= */

const ADDRESS_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 jours

/**
 * Normalisation STRICTE anti-contournement :
 * minuscules, sans accents, plus aucun espace / virgule / point / tiret,
 * abréviations courantes unifiées.
 */
function normalizeAddress(raw) {
  let s = (raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  s = s
    .replace(/\bstreet\b/g, 'rue')
    .replace(/\bst\b/g, 'saint')
    .replace(/\bste\b/g, 'sainte')
    .replace(/\bav(e|enue)?\b/g, 'avenue')
    .replace(/\bbd\b/g, 'boulevard')
    .replace(/\bboul(evard)?\b/g, 'boulevard')
    .replace(/\bpl\b/g, 'place')
    .replace(/\ballee\b/g, 'allee')
    .replace(/\bimp(asse)?\b/g, 'impasse')
    .replace(/\bche(min)?\b/g, 'chemin')
    .replace(/\bres(idence)?\b/g, 'residence')
    .replace(/\bapt?\b/g, 'appartement')
    .replace(/\bapp(art(ement)?)?\b/g, 'appartement')
    .replace(/\bbat(iment)?\b/g, 'batiment')
    .replace(/\bcedex\b/g, '')
    .replace(/\bfrance\b/g, '');

  return s.replace(/[^a-z0-9]/g, '');
}

function purgeExpiredAddresses(guildId) {
  const data = loadData();
  const list = data[guildId]?.usedAddresses;
  if (!Array.isArray(list) || list.length === 0) return;

  const now = Date.now();
  const kept = list.filter((e) => e.usedAt && now - e.usedAt < ADDRESS_TTL_MS);

  if (kept.length !== list.length) {
    data[guildId].usedAddresses = kept;
    saveData(data);
  }
}

/** Retourne l'entrée si l'adresse est encore bloquée, sinon null. */
function findUsedAddress(guildId, address) {
  purgeExpiredAddresses(guildId);

  const key = normalizeAddress(address);
  if (!key || key.length < 10) return null;

  const list = loadData()[guildId]?.usedAddresses ?? [];
  return list.find((e) => e.key === key) ?? null;
}

/** Enregistre une adresse utilisée (tous comptes confondus). */
function recordUsedAddress(guildId, address, userId) {
  const key = normalizeAddress(address);
  if (!key || key.length < 10) return;

  const data = loadData();
  data[guildId] ??= {};
  data[guildId].usedAddresses ??= [];

  const now = Date.now();
  data[guildId].usedAddresses = data[guildId].usedAddresses.filter(
    (e) => e.usedAt && now - e.usedAt < ADDRESS_TTL_MS && e.key !== key
  );
  data[guildId].usedAddresses.push({ key, original: address.trim(), userId, usedAt: now });

  saveData(data);
}

/* ================= Uber tracking ================= */

const TRACKING_PATH_RE =
  /^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?orders\/[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\/?$/;

function extractTrackingUrl(content) {
  const matches = content.match(/https:\/\/\S+/g) || [];
  for (const raw of matches) {
    const url = raw.replace(/[).,!?\]}]+$/, '');
    try {
      const u = new URL(url);
      if (u.hostname.toLowerCase() === 'delivery.uber.com' && TRACKING_PATH_RE.test(u.pathname)) {
        return url;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

/* ================= Permissions ================= */

const BASE_PERMS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.AttachFiles,
];

const BOT_PERMS = [
  ...BASE_PERMS,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.ManageChannels,
];

// Un client du site n'a pas de compte Discord : son identifiant (web:…) ne doit jamais atteindre les permissions
const isSnowflake = (id) => /^\d{17,20}$/.test(String(id ?? ''));

// Évite un doublon d'identifiant dans les permissions (erreur Discord)
function addRoleOnce(list, roleId, perms) {
  if (roleId && !list.some((o) => o.id === roleId)) list.push({ id: roleId, ...perms });
}

function openOverwrites(guild, ownerId, supportRoleId, botId, categoryRoleId = null) {
  const list = [
    { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: ownerId, allow: BASE_PERMS },
    { id: supportRoleId, allow: BASE_PERMS },
    { id: botId, allow: BOT_PERMS },
  ];
  addRoleOnce(list, categoryRoleId, { allow: BASE_PERMS });
  return list.filter((o) => isSnowflake(o.id));
}

function claimedOverwrites(guild, ownerId, cookId, supportRoleId, botId, keepSupport, categoryRoleId = null) {
  const list = [
    { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: ownerId, allow: BASE_PERMS },
    { id: cookId, allow: BASE_PERMS },
    { id: botId, allow: BOT_PERMS },
  ];
  if (keepSupport) {
    addRoleOnce(list, supportRoleId, { allow: BASE_PERMS });
    addRoleOnce(list, categoryRoleId, { allow: BASE_PERMS });
  }
  return list.filter((o) => isSnowflake(o.id));
}

function closedOverwrites(guild, ownerId, supportRoleId, botId, categoryRoleId = null) {
  const list = [
    { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: ownerId, deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] },
    {
      id: supportRoleId,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
      deny: [PermissionFlagsBits.SendMessages],
    },
    {
      id: botId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ManageChannels,
      ],
    },
  ];
  addRoleOnce(list, categoryRoleId, {
    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
    deny: [PermissionFlagsBits.SendMessages],
  });
  return list.filter((o) => isSnowflake(o.id));
}

/* ================= Panel Components V2 ================= */

function stars(rating = 5) {
  const r = Math.max(1, Math.min(5, Math.round(rating)));
  return '⭐'.repeat(r) + '☆'.repeat(5 - r);
}

function panelContainer(guild) {
  const config = getConfig(guild.id);
  const last = config?.lastReview;
  const cats = listCategories(config);

  const lebunker = guild.emojis.cache.find((e) => e.name === 'lebunker');
  const logo = lebunker ? `<:lebunker:${lebunker.id}>` : '<:lebunker:1553128462426964029>';

  const container = new ContainerBuilder().setAccentColor(COLOR);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `# ${logo} Bonap\n` + 'Choisis une catégorie ci-dessous pour ouvrir un ticket privé.'
    )
  );

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  if (last && (last.clientId || last.clientName) && last.imageUrl) {
    const rating = last.rating ?? 5;
    const comment = (last.comment?.trim() || 'Merci pour la commande !').slice(0, 500).replace(/\n/g, '\n> ');
    const when = last.publishedAt ? `<t:${Math.floor(last.publishedAt / 1000)}:R>` : '';

    // Le cuistot / la personne en charge n'existe pas forcément (tickets Aide / Services)
    const cookLabel = last.kind && last.kind !== 'mcdo' ? 'Pris en charge par' : 'Cuistot';
    const clientTxt = last.clientName ? `**Client** ${last.clientName}` : `**Client** <@${last.clientId}>`;
    const who = last.cookId ? `${clientTxt} · **${cookLabel}** <@${last.cookId}>` : clientTxt;

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## Dernier avis client\n` +
          `${stars(rating)}${when ? ` · ${when}` : ''}\n` +
          `${who}\n` +
          `> ${comment}`
      )
    );

    try {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(last.imageUrl))
      );
    } catch {
      // image invalide
    }

    if (last.jumpUrl) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`[Voir l'avis complet](${last.jumpUrl})`)
      );
    }
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent('## Dernier avis client\n_Aucun avis pour le moment._')
    );
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  if (cats.length > 0) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId('panel:category')
      .setPlaceholder('Choisis une catégorie…')
      .addOptions(
        cats.slice(0, 25).map((c) => ({
          label: String(c.label ?? c.key).slice(0, 100),
          value: c.key,
          emoji: parseEmoji(c.emoji),
          description: (c.description || 'Ouvre un ticket').slice(0, 100),
        }))
      );

    container.addActionRowComponents(new ActionRowBuilder().addComponents(menu));
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent('-# Un seul ticket actif par catégorie et par client')
  );

  return container;
}

async function updatePanelMessage(guild) {
  const config = getConfig(guild.id);
  if (!config?.panelChannelId || !config?.panelMessageId) return;

  try {
    const channel = await guild.channels.fetch(config.panelChannelId).catch(() => null);
    if (!channel?.isTextBased()) return;

    const message = await channel.messages.fetch(config.panelMessageId).catch(() => null);
    if (!message) return;

    await message.edit({
      components: [panelContainer(guild)],
      flags: MessageFlags.IsComponentsV2,
    });
  } catch (err) {
    console.error('[updatePanelMessage]', err);
  }
}

/* ================= Modals & Boutons ================= */

function orderModal() {
  const price = new TextInputBuilder()
    .setCustomId('price')
    .setLabel('Prix total TTC (€)')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('Exemple : 32,50')
    .setMaxLength(16)
    .setRequired(true);

  const address = new TextInputBuilder()
    .setCustomId('address')
    .setLabel('Adresse de livraison')
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder('Numéro, rue, code postal, ville et complément utile')
    .setMinLength(10)
    .setMaxLength(1000)
    .setRequired(true);

  const referral = new TextInputBuilder()
    .setCustomId('referral')
    .setLabel('Code de parrainage (facultatif)')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('Exemple : K7M2-XQ9A')
    .setMaxLength(20)
    .setRequired(false);

  return new ModalBuilder()
    .setCustomId('ticket:order_modal')
    .setTitle('Commande Mcdo+ -50%')
    .addComponents(
      new ActionRowBuilder().addComponents(price),
      new ActionRowBuilder().addComponents(address),
      new ActionRowBuilder().addComponents(referral)
    );
}

function ticketButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:claim').setLabel('Prendre en charge').setEmoji('👨‍🍳').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('ticket:unclaim').setLabel('Libérer le ticket').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('ticket:close').setLabel('Fermer le ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger)
  );
}

function archiveButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:reopen').setLabel('Réouvrir le ticket').setEmoji('🔓').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('ticket:delete').setLabel('Supprimer définitivement').setEmoji('🗑️').setStyle(ButtonStyle.Danger)
  );
}

function confirmDeleteRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:delete_confirm').setLabel('Confirmer la suppression').setStyle(ButtonStyle.Danger)
  );
}

function ticketEmbed(kind, user, cat, { price, discountPercent = 50, finalPrice, address, freeFees, parrainId, web } = {}) {
  const emoji = cat?.emoji || '🎫';
  const label = cat?.label || kind;

  if (cat?.special === 'mcdo' || kind === 'mcdo') {
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${emoji} Nouvelle commande Mcdo+ -${discountPercent}%`)
      .addFields({ name: 'Client', value: web ? `${web.name} *(commande depuis le site)*` : `${user}` });
    if (web) embed.addFields({ name: 'Contact', value: web.contact });
    embed.addFields(
      { name: 'Prix panier TTC', value: `${formatAmount(price)} €` },
      { name: `Prix après réduction (-${discountPercent}%)`, value: `${formatAmount(finalPrice ?? price * (1 - discountPercent / 100))} €` },
      { name: 'Adresse de livraison', value: address }
    );
    if (freeFees) {
      let who = 'Parrainage en cours';
      if (parrainId) who = isSnowflake(parrainId) ? `Parrainé par <@${parrainId}>` : 'Parrainé par un client du site';
      embed.addFields({ name: '🎁 Frais de livraison offerts', value: who });
    }
    return embed;
  }

  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`${emoji} ${label}`)
    .setDescription("Explique ta demande ici, un membre de l'équipe te répondra.")
    .addFields({ name: 'Client', value: `${user}` });
}

/* ================= Création / fermeture ================= */

async function replyConfigError(interaction) {
  const msg = {
    content: '❌ Les tickets ne sont pas configurés. Un administrateur doit lancer `/setup-ticket`.',
    flags: MessageFlags.Ephemeral,
  };
  if (interaction.deferred || interaction.replied) await interaction.followUp(msg);
  else await interaction.reply(msg);
}

async function createTicket(interaction, kind, extra = {}) {
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }

  const { guild } = interaction;
  const config = getConfig(guild.id);
  if (!configComplete(config)) return replyConfigError(interaction);

  const cat = getCategory(config, kind);
  if (!cat) {
    return interaction.followUp({ content: "❌ Cette catégorie n'existe plus.", flags: MessageFlags.Ephemeral });
  }
  const isMcdo = cat.special === 'mcdo' || kind === 'mcdo';

  const category = guild.channels.cache.get(cat.id);
  const support = guild.roles.cache.get(config.supportRoleId);
  const catRole = cat.roleId ? guild.roles.cache.get(cat.roleId) : null;

  if (category?.type !== ChannelType.GuildCategory || !support) {
    return interaction.followUp({
      content: '❌ Configuration des tickets incorrecte. Contacte un administrateur.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const existing = findOpenTicket(guild, config, interaction.user.id, kind);
  if (existing) {
    return interaction.followUp({
      content: `Tu as déjà un ticket ouvert dans cette catégorie : ${existing}`,
      flags: MessageFlags.Ephemeral,
    });
  }

  // Mcdo+ : 1 adresse = 1 commande / 30 jours (tous comptes)
  if (isMcdo && extra.address) {
    const used = findUsedAddress(guild.id, extra.address);
    if (used) {
      const remaining = ADDRESS_TTL_MS - (Date.now() - used.usedAt);
      const days = Math.max(1, Math.ceil(remaining / (24 * 60 * 60 * 1000)));
      return interaction.followUp({
        content:
          `❌ Cette adresse a **déjà été utilisée** récemment.\n\n` +
          `Réutilisation possible dans **${days} jour(s)**.\n` +
          `Même avec un autre compte, ou en changeant espaces / virgules / accents, c’est bloqué.`,
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  // Parrainage (Mcdo+) : le code est vérifié AVANT de créer quoi que ce soit
  let referral = null; // { code, parrainId }
  if (isMcdo) {
    let rawCode = '';
    try {
      rawCode = interaction.fields?.getTextInputValue('referral') ?? '';
    } catch {
      rawCode = ''; // ancien formulaire sans ce champ
    }
    if (rawCode.trim()) {
      const check = await parrainage.validateCode(guild, interaction.member, interaction.user.id, rawCode, {
        address: extra.address ?? null,
      });
      if (!check.ok) {
        return interaction.followUp({ content: check.error, flags: MessageFlags.Ephemeral });
      }
      referral = { code: check.code, parrainId: check.parrainId };
    }
  }

  let name = `${kind}-${interaction.user.id}`;
  if (isMcdo && extra.price) {
    const slug = slugify(interaction.user.displayName) || interaction.user.id;
    name = `${formatAmount(extra.price)}e-${slug}`;
  }

  let channel;
  try {
    channel = await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites: openOverwrites(
        guild,
        interaction.user.id,
        support.id,
        guild.client.user.id,
        catRole?.id ?? null
      ),
      topic: `Ticket de ${interaction.user.tag}`,
      reason: "Ouverture d'un ticket",
    });
  } catch (err) {
    console.error('Échec de création du ticket :', err);
    return interaction.followUp({
      content: '❌ Impossible de créer le ticket. Vérifie les permissions du bot.',
      flags: MessageFlags.Ephemeral,
    });
  }

  // Frais offerts : via le code saisi, ou grâce à un parrainage déjà en cours
  let freeFees = false;
  if (isMcdo) {
    if (referral) {
      await parrainage.applyReferral(guild, interaction.user.id, referral.parrainId, referral.code, channel.id);
      freeFees = true;
    } else if (parrainage.getCredits(guild.id, interaction.user.id) > 0) {
      freeFees = true;
    }
  }

  // L'état est enregistré tout de suite : même si l'envoi du message échoue, le ticket est connu du bot
  setState(guild.id, channel.id, {
    status: 'open',
    ownerId: interaction.user.id,
    kind,
    claimed: false,
    cookId: null,
    tracking: false,
    reviewed: false,
    price: extra.price ?? null,
    address: extra.address ?? null,
    awaitingScreenshot: isMcdo,
    isMcdo,
    freeFees,
    referral: referral ? { parrainId: referral.parrainId, code: referral.code } : null,
  });

  if (isMcdo && extra.address) {
    recordUsedAddress(guild.id, extra.address, interaction.user.id);
  }

  try {
    await channel.send({
      content: catRole ? `${catRole}` : undefined,
      embeds: [ticketEmbed(kind, interaction.user, cat, { ...extra, freeFees, parrainId: referral?.parrainId })],
      components: [ticketButtons()],
    });

    if (isMcdo) {
      await channel.send('📸 Envoie maintenant la capture (PNG ou JPEG) de ta commande dans ce salon.');
    }
  } catch (err) {
    console.error("Ticket créé mais message d'accueil non envoyé :", err);
  }

  await interaction.followUp({ content: `✅ Ton ticket est ouvert : ${channel}`, flags: MessageFlags.Ephemeral });
}

async function archiveTicket(channel, state, reason, { reviewed = false } = {}) {
  const guild = channel.guild;
  const config = getConfig(guild.id);
  const history = guild.channels.cache.get(config.historyCategoryId);
  const support = guild.roles.cache.get(config.supportRoleId);
  const cat = getCategory(config, state.kind);

  if (history?.type !== ChannelType.GuildCategory || !support) {
    throw new Error('La catégorie Historique ou le rôle support est mal configuré.');
  }

  const overwrites = closedOverwrites(guild, state.ownerId, support.id, guild.client.user.id, cat?.roleId ?? null);

  await channel.edit({ parent: history.id, permissionOverwrites: overwrites, reason });

  setState(guild.id, channel.id, { status: 'closed', reviewed: reviewed || state.reviewed });

  // Commande d'un filleul terminée avec avis (Discord ou site) : le parrain est récompensé
  if (reviewed || state.reviewed) {
    await parrainage.rewardParrain(guild, channel.id).catch((err) => console.error('[PARRAINAGE] Récompense impossible :', err.message));
  }

  await channel.send({
    content: 'Ticket archivé. Seuls les administrateurs peuvent le supprimer définitivement.',
    components: [archiveButtons()],
  });

  // Transcript (.txt) envoyé dans le salon prévu à cet effet (si configuré)
  if (config.transcriptChannelId) {
    try {
      const { generateTranscript } = require('./transcript');
      const transcriptChannel = await guild.channels.fetch(config.transcriptChannelId);
      const { buffer, filename } = await generateTranscript(channel);
      await transcriptChannel.send({
        content: `📄 Transcript du ticket **${channel.name}** — client ${state.source === 'web' ? `${state.web?.name ?? 'site'} (site)` : `<@${state.ownerId}>`}`,
        allowedMentions: { parse: [] },
        files: [new AttachmentBuilder(buffer, { name: filename })],
      });
    } catch (err) {
      console.error('Impossible de générer/envoyer le transcript :', err);
    }
  }
}

function isArchiveChannel(channel, state, config) {
  return !!state && state.status === 'closed' && channel.parentId === config?.historyCategoryId;
}

module.exports = {
  COLOR,
  getConfig,
  setConfig,
  configComplete,
  getCategory,
  getCategoryId,
  listCategories,
  parseEmoji,
  getState,
  setState,
  findOpenTicket,
  slugify,
  formatAmount,
  parsePrice,
  normalizeAddress,
  findUsedAddress,
  recordUsedAddress,
  purgeExpiredAddresses,
  extractTrackingUrl,
  openOverwrites,
  claimedOverwrites,
  closedOverwrites,
  panelContainer,
  updatePanelMessage,
  orderModal,
  ticketButtons,
  archiveButtons,
  confirmDeleteRow,
  ticketEmbed,
  createTicket,
  archiveTicket,
  isArchiveChannel,
  isSnowflake,
  replyConfigError,
  stars,
};
