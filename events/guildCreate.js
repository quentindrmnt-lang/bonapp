const { Events } = require('discord.js');
const { registerCommands } = require('../utils/registerCommands');

module.exports = {
  name: Events.GuildCreate,
  async execute(guild) {
    await registerCommands(guild);
  },
};
