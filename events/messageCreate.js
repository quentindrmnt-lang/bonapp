const { Events, EmbedBuilder } = require('discord.js');
const { getConfig, configComplete, getState, setState, extractTrackingUrl } = require('../utils/tickets');

module.exports = {
  name: Events.MessageCreate,
  async execute(message) {
    if (message.author.bot || !message.guild) return;

    const config = getConfig(message.guild.id);
    if (!configComplete(config)) return;

    const state = getState(message.guild.id, message.channel.id);

    // Accusé de réception de la capture pour une commande McDo en attente
    if (state?.status === 'open' && state.kind === 'mcdo' && state.awaitingScreenshot) {
      if (message.author.id === state.ownerId && message.attachments.some((a) => /image\/(png|jpeg)/.test(a.contentType || ''))) {
        setState(message.guild.id, message.channel.id, { awaitingScreenshot: false });
        await message.reply('📸 Capture reçue, merci !').catch(() => {});
      }
    }

    // Détection du lien de suivi Uber dans un ticket McDo ouvert
    if (!state || state.status !== 'open' || state.kind !== 'mcdo') return;

    const url = extractTrackingUrl(message.content);
    if (!url) return;

    const support = message.guild.roles.cache.get(config.supportRoleId);
    const isAllowed =
      message.member?.permissions.has('Administrator') ||
      message.author.id === state.cookId ||
      (support && message.member?.roles.cache.has(support.id));
    if (!isAllowed) return;

    const updates = { tracking: true, trackingUrl: url, trackingAt: Date.now() };
    if (!state.cookId) updates.cookId = message.author.id;
    setState(message.guild.id, message.channel.id, updates);

    // Commande passée depuis le site : le client voit le suivi sur le site, pas sur Discord
    if (state.source === 'web') {
      await message.channel
        .send({ content: '✅ Lien de suivi transmis au client sur le site.', allowedMentions: { parse: [] } })
        .catch(() => {});
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(0x363636)
      .setDescription(
        "📍 Consulte régulièrement le suivi et sois là avant le livreur, car il n'a aucun moyen de te joindre. " +
          "Si ta commande n'est pas récupérée à temps, nous ne sommes en aucun cas responsables.\n\n" +
          '📸 Une fois ta commande reçue, utilise **/avis** dans ce ticket avec une **photo**. ' +
          'Le texte sera généré automatiquement et ton avis publié dans le salon des avis clients, ' +
          'puis ton ticket sera fermé et déplacé dans Historique.\n\n' +
          'Bon appétit et merci pour ta confiance ! 🍟'
      );
    await message.channel.send({ embeds: [embed] }).catch(() => {});
  },
};
