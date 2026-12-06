const { Events } = require('discord.js');
const { registerCommands } = require('../utils/registerCommands');
const { restoreSiteMessage } = require('../utils/siteMessage');

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    console.log(`Connecté en tant que ${client.user.tag}`);
    // Remplace la liste des commandes du serveur : les anciennes commandes disparaissent de Discord
    for (const guild of client.guilds.cache.values()) await registerCommands(guild);
    console.log('Commandes enregistrées.');
    // Restaure l'embed public du site après chaque redémarrage.
    for (const guild of client.guilds.cache.values()) {
      try {
        await restoreSiteMessage(guild);
      } catch (err) {
        console.error(`[SITE] Restauration impossible sur ${guild.name} :`, err);
      }
    }
  },
};
