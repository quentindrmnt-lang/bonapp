const { Events } = require('discord.js');
const { registerCommands } = require('../utils/registerCommands');

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    console.log(`Connecté en tant que ${client.user.tag}`);
    // Remplace la liste des commandes du serveur : les anciennes commandes disparaissent de Discord
    for (const guild of client.guilds.cache.values()) await registerCommands(guild);
    console.log('Commandes enregistrées.');
  },
};
