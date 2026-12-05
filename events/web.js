const { Events } = require('discord.js');

// Démarre le site en même temps que le bot. Si le site plante, le bot continue de fonctionner.
module.exports = {
  name: Events.ClientReady,
  once: true,
  execute(client) {
    if (process.env.WEB_ENABLED === '0') return;
    try {
      require('../web/server').startWebServer(client);
    } catch (err) {
      console.error('[WEB] Le site n\'a pas pu démarrer :', err);
    }
  },
};
