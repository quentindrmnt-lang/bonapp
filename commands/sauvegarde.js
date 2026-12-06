const fs = require('fs');
const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, AttachmentBuilder } = require('discord.js');
const { DATA_FILE } = require('../utils/data');

// Sur Railway on ne peut pas ouvrir les fichiers comme sur PebbleHost :
// cette commande envoie une copie de data.json, visible uniquement par l'administrateur.
module.exports = {
  data: new SlashCommandBuilder()
    .setName('sauvegarde')
    .setDescription('Recevoir une copie de sauvegarde des données du bot (data.json)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false),

  async execute(interaction) {
    let buffer;
    try {
      buffer = fs.readFileSync(DATA_FILE);
    } catch {
      return interaction.reply({ content: '❌ Aucun fichier de données trouvé.', flags: MessageFlags.Ephemeral });
    }
    if (buffer.length > 24 * 1024 * 1024) {
      return interaction.reply({ content: '❌ Le fichier de données est trop volumineux pour être envoyé ici.', flags: MessageFlags.Ephemeral });
    }

    const date = new Date().toISOString().slice(0, 10);
    await interaction.reply({
      content:
        '💾 Voici la sauvegarde de tes données.\n' +
        '⚠️ Elle contient des informations personnelles (adresses, contacts) : ne la partage avec personne.',
      files: [new AttachmentBuilder(buffer, { name: `data-${date}.json` })],
      flags: MessageFlags.Ephemeral,
    });
  },
};
