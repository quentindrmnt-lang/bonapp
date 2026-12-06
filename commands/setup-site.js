const {
  SlashCommandBuilder,
  ChannelType,
  PermissionFlagsBits,
  MessageFlags,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const { getConfig, setConfig, COLOR } = require('../utils/tickets');

const P = PermissionFlagsBits;

// Salons visibles par tout le monde mais en lecture seule
const PUBLIC_READ_ONLY = {
  ViewChannel: true,
  ReadMessageHistory: true,
  SendMessages: false,
  AddReactions: false,
  CreatePublicThreads: false,
  CreatePrivateThreads: false,
  SendMessagesInThreads: false,
};

const BOT_IN_PUBLIC = { ViewChannel: true, SendMessages: true, EmbedLinks: true, AttachFiles: true, ReadMessageHistory: true };

const hidden = (guild, staffRoleId, botId, { staffCanWrite = true } = {}) => [
  { id: guild.id, deny: [P.ViewChannel] },
  {
    id: staffRoleId,
    allow: [P.ViewChannel, P.ReadMessageHistory, ...(staffCanWrite ? [P.SendMessages, P.AttachFiles] : [])],
    deny: staffCanWrite ? [] : [P.SendMessages],
  },
  { id: botId, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks, P.AttachFiles, P.ManageChannels] },
];

async function ensure(guild, existingId, type, options) {
  const found = existingId ? guild.channels.cache.get(existingId) : null;
  if (found?.type === type) {
    await found.permissionOverwrites.set(options.permissionOverwrites).catch(() => {});
    return found;
  }
  return guild.channels.create({ type, ...options, reason: 'Configuration du site' });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('setup-site')
    .setDescription('Configure le serveur : salon du site, salon des avis et salons cachés pour le staff')
    .addStringOption((o) => o.setName('lien').setDescription('Adresse de ton site (https://…)').setRequired(true))
    .addChannelOption((o) =>
      o.setName('salon_site').setDescription('Salon public où afficher le bouton vers le site').addChannelTypes(ChannelType.GuildText).setRequired(true)
    )
    .addChannelOption((o) =>
      o.setName('salon_avis').setDescription('Salon public où seront publiés les avis clients').addChannelTypes(ChannelType.GuildText).setRequired(true)
    )
    .addRoleOption((o) => o.setName('role_staff').setDescription('Rôle de ton équipe (voit et prend en charge les commandes)').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild } = interaction;

    let origin;
    try {
      const url = new URL(interaction.options.getString('lien', true).trim());
      if (!['https:', 'http:'].includes(url.protocol)) throw new Error('protocole');
      origin = url.origin;
    } catch {
      return interaction.editReply("❌ Le lien du site n'est pas valide. Exemple : `https://mon-site.up.railway.app`");
    }

    const siteChannel = interaction.options.getChannel('salon_site', true);
    const avisChannel = interaction.options.getChannel('salon_avis', true);
    const staffRole = interaction.options.getRole('role_staff', true);
    if (siteChannel.id === avisChannel.id) {
      return interaction.editReply('❌ Le salon du site et le salon des avis doivent être deux salons différents.');
    }

    const botId = guild.client.user.id;
    const previous = getConfig(guild.id) ?? {};
    const warnings = [];

    try {
      // 1) Salons cachés pour le staff (réutilisés si tu relances la commande)
      const orders = await ensure(guild, previous.categories?.mcdo?.id, ChannelType.GuildCategory, {
        name: '📦 Commandes',
        permissionOverwrites: hidden(guild, staffRole.id, botId),
      });
      const history = await ensure(guild, previous.historyCategoryId, ChannelType.GuildCategory, {
        name: '🗄️ Historique',
        permissionOverwrites: hidden(guild, staffRole.id, botId),
      });
      const transcripts = await ensure(guild, previous.transcriptChannelId, ChannelType.GuildText, {
        name: 'transcripts',
        parent: history.id,
        permissionOverwrites: hidden(guild, staffRole.id, botId, { staffCanWrite: false }),
      });

      // 2) Salons publics en lecture seule
      for (const channel of [siteChannel, avisChannel]) {
        try {
          await channel.permissionOverwrites.edit(guild.roles.everyone, PUBLIC_READ_ONLY);
          await channel.permissionOverwrites.edit(guild.members.me, BOT_IN_PUBLIC);
        } catch {
          warnings.push(`Je n'ai pas pu régler les permissions de ${channel} : mets-le en lecture seule à la main.`);
        }
      }

      // 3) Configuration utilisée par le site et par le bot
      setConfig(guild.id, {
        categories: {
          mcdo: {
            key: 'mcdo',
            id: orders.id,
            special: 'mcdo',
            label: 'Commande McDo',
            emoji: '🍔',
            description: 'Commande passée depuis le site',
            roleId: staffRole.id,
          },
        },
        historyCategoryId: history.id,
        transcriptChannelId: transcripts.id,
        supportRoleId: staffRole.id,
        avisChannelId: avisChannel.id,
        siteUrl: origin,
        panelChannelId: null,
        panelMessageId: null,
      });

      // 4) Message du salon #site : sobre, un titre et deux boutons
      const embed = new EmbedBuilder()
        .setColor(COLOR)
        .setTitle('Bonap')
        .setDescription('Commande ton Mcdo+ à −50 %, suis ta livraison en direct et laisse ton avis.\nSans compte, sans Discord.');
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Commander sur le site').setStyle(ButtonStyle.Link).setURL(origin),
        new ButtonBuilder().setLabel('Parrainage · livraison offerte').setStyle(ButtonStyle.Link).setURL(`${origin}/parrainage`)
      );
      const payload = { embeds: [embed], components: [row] };

      let message = null;
      if (previous.siteMessageId && previous.siteMessageChannelId === siteChannel.id) {
        message = await siteChannel.messages.fetch(previous.siteMessageId).catch(() => null);
        if (message) await message.edit(payload);
      }
      if (!message) message = await siteChannel.send(payload);
      setConfig(guild.id, { siteMessageChannelId: siteChannel.id, siteMessageId: message.id });

      await interaction.editReply(
        '✅ Serveur configuré.\n\n' +
          `**Visible par tout le monde (lecture seule)**\n• ${siteChannel} : bouton vers ${origin}\n• ${avisChannel} : avis des clients\n\n` +
          `**Caché, réservé à ${staffRole}**\n• ${orders} : une commande du site = un salon ici\n• ${history} : commandes terminées\n• ${transcripts} : transcripts\n\n` +
          (warnings.length ? `⚠️ ${warnings.join('\n⚠️ ')}\n\n` : '') +
          `Pour que l'équipe voie les commandes, donne-lui le rôle ${staffRole}.`
      );
    } catch (err) {
      console.error('[SETUP-SITE]', err);
      await interaction.editReply(
        "❌ Impossible de terminer la configuration. Vérifie que le bot a les permissions **Gérer les salons** et **Gérer les rôles**, et que son rôle est placé au-dessus de ceux qu'il doit gérer."
      );
    }
  },
};
