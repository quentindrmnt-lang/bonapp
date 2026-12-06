const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const { COLOR } = require('./tickets');

function siteMessagePayload(origin) {
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('Bonap')
    .setDescription('Commande ton Mcdo+ à −50 %, suis ta livraison en direct et laisse ton avis.\\nSans compte, sans Discord.');

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setLabel('Commander sur le site').setStyle(ButtonStyle.Link).setURL(origin),
    new ButtonBuilder().setLabel('Parrainage · livraison offerte').setStyle(ButtonStyle.Link).setURL(`${origin}/parrainage`)
  );

  return { embeds: [embed], components: [row] };
}

/**
 * Réconcilie le message public du site au démarrage :
 * - édite le message enregistré s'il existe ;
 * - le recrée s'il a été supprimé ;
 * - enregistre le nouvel ID pour les prochains redémarrages.
 */
async function restoreSiteMessage(guild) {
  const { getConfig, setConfig } = require('./tickets');
  const config = getConfig(guild.id);
  if (!config?.siteUrl || !config?.siteMessageChannelId) return;

  const channel = await guild.channels.fetch(config.siteMessageChannelId).catch(() => null);
  if (!channel?.isTextBased() || !channel.messages) {
    console.warn(`[SITE] Salon du message introuvable pour ${guild.name} (${guild.id}). Relance /setup-site.`);
    return;
  }

  const payload = siteMessagePayload(config.siteUrl);
  let message = config.siteMessageId
    ? await channel.messages.fetch(config.siteMessageId).catch(() => null)
    : null;

  if (message) {
    await message.edit(payload);
    console.log(`[SITE] Embed Bonap restauré dans #${channel.name} (${guild.name}).`);
    return;
  }

  message = await channel.send(payload);
  setConfig(guild.id, {
    siteMessageChannelId: channel.id,
    siteMessageId: message.id,
  });
  console.log(`[SITE] Embed Bonap recréé dans #${channel.name} (${guild.name}).`);
}

module.exports = { siteMessagePayload, restoreSiteMessage };
