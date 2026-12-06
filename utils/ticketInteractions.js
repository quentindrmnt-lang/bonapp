const { MessageFlags } = require('discord.js');
const {
  getConfig,
  configComplete,
  getCategory,
  getCategoryId,
  getState,
  setState,
  findOpenTicket,
  orderModal,
  parsePrice,
  createTicket,
  archiveTicket,
  claimedOverwrites,
  openOverwrites,
  ticketButtons,
  confirmDeleteRow,
  isArchiveChannel,
  replyConfigError,
} = require('../utils/tickets');

async function replyError(interaction, content) {
  const msg = { content, flags: MessageFlags.Ephemeral };
  if (interaction.deferred || interaction.replied)
    await interaction.followUp(msg).catch(() => {});
  else await interaction.reply(msg).catch(() => {});
}

async function handlePanelSelect(interaction) {
  const choice = interaction.values[0];
  const config = getConfig(interaction.guild.id);
  const cat = getCategory(config, choice);

  // Catégorie spéciale McDo → modal prix + adresse
  if (cat?.special === 'mcdo' || choice === 'mcdo') {
    await interaction.showModal(orderModal());
    return;
  }
  await createTicket(interaction, choice);
}

async function handleOrderModal(interaction) {
  let price;
  try {
    price = parsePrice(interaction.fields.getTextInputValue('price'));
  } catch (err) {
    return interaction.reply({
      content: `❌ ${err.message} Sélectionne à nouveau Commande McDo pour corriger.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const address = interaction.fields.getTextInputValue('address').trim();
  if (address.length < 10) {
    return interaction.reply({
      content: '❌ Indique une adresse de livraison complète.',
      flags: MessageFlags.Ephemeral,
    });
  }

  await createTicket(interaction, 'mcdo', { price, address });
}

async function handleClaim(interaction) {
  const { guild, channel, user, member } = interaction;
  const config = getConfig(guild.id);
  if (!configComplete(config)) return replyConfigError(interaction);

  const state = getState(guild.id, channel.id);
  if (!state || state.status !== 'open')
    return replyError(interaction, "Ce ticket n'est pas actif.");
  if (state.claimed)
    return replyError(
      interaction,
      `Ce ticket est déjà pris en charge par <@${state.cookId}>.`
    );
  if (user.id === state.ownerId)
    return replyError(
      interaction,
      'Tu ne peux pas prendre en charge ton propre ticket.'
    );

  // Seuls le rôle de la catégorie, le support global ou un admin peuvent claim
  const cat = getCategory(config, state.kind);
  const isAdmin = member.permissions?.has('Administrator');
  const hasSupport = member.roles.cache.has(config.supportRoleId);
  const hasCatRole = cat?.roleId && member.roles.cache.has(cat.roleId);

  if (!isAdmin && !hasSupport && !hasCatRole) {
    return replyError(
      interaction,
      cat?.roleId
        ? `Seul le rôle <@&${cat.roleId}>, le support ou un admin peut prendre en charge ce ticket.`
        : 'Tu n\'as pas la permission de prendre en charge ce ticket.'
    );
  }

  let owner;
  if (state.source === 'web') {
    owner = { id: state.ownerId }; // client du site : pas de compte Discord
  } else {
    try {
      owner = await guild.members.fetch(state.ownerId);
    } catch {
      return replyError(
        interaction,
        'Le client a quitté le serveur. Un administrateur peut archiver ce ticket.'
      );
    }
  }

  const keepSupport = state.kind === 'aide';
  await channel.permissionOverwrites.set(
    claimedOverwrites(
      guild,
      owner.id,
      user.id,
      config.supportRoleId,
      guild.client.user.id,
      keepSupport,
      cat?.roleId ?? null
    ),
    `Ticket pris en charge par ${user.id}`
  );

  setState(guild.id, channel.id, { claimed: true, cookId: user.id });

  const access = keepSupport
    ? "Le rôle Support conserve aussi son accès à ce ticket d'aide."
    : 'Seuls le client, ce cuistot et les administrateurs ont maintenant accès au ticket.';

  await channel.send(`👨‍🍳 Ticket pris en charge par ${user}. ${access}`);
  await interaction.reply({
    content: '✅ Tu as pris en charge ce ticket.',
    flags: MessageFlags.Ephemeral,
  });
}

async function handleUnclaim(interaction) {
  const { guild, channel, user } = interaction;
  const config = getConfig(guild.id);
  if (!configComplete(config)) return replyConfigError(interaction);

  const state = getState(guild.id, channel.id);
  if (!state || state.status !== 'open' || !state.claimed) {
    return replyError(interaction, "Ce ticket n'est pas pris en charge.");
  }

  const isAdmin = interaction.memberPermissions?.has('Administrator');
  if (!isAdmin && user.id !== state.cookId) {
    return replyError(
      interaction,
      'Seuls le cuistot assigné et les administrateurs peuvent libérer ce ticket.'
    );
  }

  const cat = getCategory(config, state.kind);
  await channel.permissionOverwrites.set(
    openOverwrites(
      guild,
      state.ownerId,
      config.supportRoleId,
      guild.client.user.id,
      cat?.roleId ?? null
    ),
    `Ticket libéré par ${user.id}`
  );

  setState(guild.id, channel.id, { claimed: false, cookId: null });
  await channel.send(
    `↩️ Ticket libéré par ${user}. Il est de nouveau disponible.`
  );
  await interaction.reply({
    content: '✅ Ticket libéré.',
    flags: MessageFlags.Ephemeral,
  });
}

async function handleClose(interaction) {
  const { guild, channel, user } = interaction;
  const config = getConfig(guild.id);
  if (!configComplete(config)) return replyConfigError(interaction);

  const state = getState(guild.id, channel.id);
  if (!state || state.status !== 'open') {
    return replyError(interaction, "Ce ticket n'est pas actif.");
  }

  const isAdmin = interaction.memberPermissions?.has('Administrator');
  const isCook = state.cookId && user.id === state.cookId;
  const isOwner = user.id === state.ownerId;

  if (!isAdmin && !isCook && !isOwner) {
    return replyError(interaction, 'Tu ne peux pas fermer ce ticket.');
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    await archiveTicket(channel, state, `Ticket fermé par ${user.id}`);
  } catch (err) {
    console.error('Erreur de fermeture :', err);
    return interaction.followUp({
      content: `❌ ${err.message}`,
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.message.edit({ components: [] }).catch(() => {});
  await interaction.followUp({
    content: '✅ Ticket fermé et déplacé dans Historique.',
    flags: MessageFlags.Ephemeral,
  });
}

async function handleReopen(interaction) {
  const { guild, channel, user } = interaction;
  if (!interaction.memberPermissions?.has('Administrator')) {
    return replyError(interaction, 'Réouverture réservée aux administrateurs.');
  }

  const config = getConfig(guild.id);
  if (!configComplete(config)) return replyConfigError(interaction);

  const state = getState(guild.id, channel.id);
  if (!isArchiveChannel(channel, state, config)) {
    return replyError(interaction, "Ce ticket n'est pas archivé.");
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const existing = findOpenTicket(guild, config, state.ownerId, state.kind);
  if (existing) {
    return interaction.followUp({
      content: `Le client a déjà un ticket actif de ce type : ${existing}. Ferme-le avant de réouvrir celui-ci.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const categoryId = getCategoryId(config, state.kind);
  const category = guild.channels.cache.get(categoryId);
  const support = guild.roles.cache.get(config.supportRoleId);

  if (category?.type !== 4 || !support) {
    return interaction.followUp({
      content: '❌ La catégorie Tickets ou le rôle Support est mal configuré.',
      flags: MessageFlags.Ephemeral,
    });
  }

  if (state.source !== 'web') {
    try {
      await guild.members.fetch(state.ownerId);
    } catch {
      return interaction.followUp({
        content:
          '❌ Le client a quitté le serveur : impossible de réouvrir son ticket.',
        flags: MessageFlags.Ephemeral,
      });
    }
  }

  const cat = getCategory(config, state.kind);
  let overwrites;
  if (state.claimed && state.cookId) {
    const keepSupport = state.kind === 'aide';
    overwrites = claimedOverwrites(
      guild,
      state.ownerId,
      state.cookId,
      support.id,
      guild.client.user.id,
      keepSupport,
      cat?.roleId ?? null
    );
  } else {
    overwrites = openOverwrites(
      guild,
      state.ownerId,
      support.id,
      guild.client.user.id,
      cat?.roleId ?? null
    );
  }

  await channel.edit({
    parent: category.id,
    permissionOverwrites: overwrites,
    reason: `Ticket réouvert par ${user.id}`,
  });

  setState(guild.id, channel.id, { status: 'open' });

  await channel.send({
    content: '🔓 Ticket réouvert et replacé dans Tickets.',
    components: [ticketButtons()],
  });

  await interaction.message.edit({ components: [] }).catch(() => {});
  await interaction.followUp({
    content: `✅ Ticket réouvert : ${channel}`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleDelete(interaction) {
  const { guild, channel } = interaction;
  if (!interaction.memberPermissions?.has('Administrator')) {
    return replyError(interaction, 'Suppression réservée aux administrateurs.');
  }

  const config = getConfig(guild.id);
  const state = getState(guild.id, channel.id);

  if (!isArchiveChannel(channel, state, config)) {
    return replyError(
      interaction,
      "Ce salon n'est pas un ticket dans Historique."
    );
  }

  await interaction.reply({
    content:
      'Supprimer définitivement ce ticket et tous ses messages ? Cette action est irréversible.',
    components: [confirmDeleteRow()],
    flags: MessageFlags.Ephemeral,
  });
}

async function handleDeleteConfirm(interaction) {
  const { guild, channel, user } = interaction;
  if (!interaction.memberPermissions?.has('Administrator')) {
    return replyError(interaction, 'Suppression réservée aux administrateurs.');
  }

  const config = getConfig(guild.id);
  const state = getState(guild.id, channel.id);

  if (!isArchiveChannel(channel, state, config)) {
    return replyError(
      interaction,
      "Ce salon n'est plus un ticket archivé."
    );
  }

  await interaction.reply({
    content: '🗑️ Suppression en cours…',
    flags: MessageFlags.Ephemeral,
  });

  await channel.delete(`Suppression confirmée par ${user.id}`).catch((err) => {
    console.error('Impossible de supprimer le salon :', err);
  });
}

const BUTTON_HANDLERS = {
  'ticket:claim': handleClaim,
  'ticket:unclaim': handleUnclaim,
  'ticket:close': handleClose,
  'ticket:reopen': handleReopen,
  'ticket:delete': handleDelete,
  'ticket:delete_confirm': handleDeleteConfirm,
};

async function handleTicketButton(interaction) {
  const handler = BUTTON_HANDLERS[interaction.customId];
  if (!handler) return;
  try {
    await handler(interaction);
  } catch (err) {
    console.error(`Erreur bouton ${interaction.customId} :`, err);
    await replyError(
      interaction,
      '❌ Une erreur est survenue. Vérifie les permissions du bot.'
    );
  }
}

module.exports = {
  handlePanelSelect,
  handleOrderModal,
  handleTicketButton,
};
