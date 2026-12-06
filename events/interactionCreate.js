const { Events, MessageFlags } = require('discord.js');
const { handleTicketButton } = require('../utils/ticketInteractions');

module.exports = {
  name: Events.InteractionCreate,
  async execute(interaction) {
    try {
      if (interaction.isChatInputCommand()) {
        const command = interaction.client.commands.get(interaction.commandName);
        if (command) await command.execute(interaction);
        return;
      }
      // Boutons des salons de commande : prendre en charge, libérer, fermer, réouvrir, supprimer
      if (interaction.isButton() && interaction.customId.startsWith('ticket:')) {
        await handleTicketButton(interaction);
      }
    } catch (err) {
      console.error('Erreur interaction :', err);
      const msg = { content: '❌ Une erreur est survenue.', flags: MessageFlags.Ephemeral };
      if (interaction.replied || interaction.deferred) await interaction.followUp(msg).catch(() => {});
      else await interaction.reply(msg).catch(() => {});
    }
  },
};
