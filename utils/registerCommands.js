// Enregistre toutes les commandes du dossier /commands sur un serveur (instantané)
async function registerCommands(guild) {
  try {
    const body = guild.client.commands.map((c) => c.data.toJSON());
    await guild.commands.set(body);
  } catch (err) {
    console.error(`Impossible d'enregistrer les commandes sur ${guild.name} :`, err.message);
  }
}

module.exports = { registerCommands };
