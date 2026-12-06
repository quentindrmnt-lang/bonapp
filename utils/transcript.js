/* Génère un transcript texte lisible d'un salon de ticket. */
async function generateTranscript(channel) {
  const all = [];
  let before;
  for (let i = 0; i < 50; i++) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (batch.size === 0) break;
    all.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  all.reverse(); // ordre chronologique

  const lines = [`Transcript du salon #${channel.name} (${channel.id})`, `Généré le ${new Date().toISOString()}`, ''];
  for (const msg of all) {
    const time = msg.createdAt.toISOString().replace('T', ' ').slice(0, 19);
    const author = msg.author ? `${msg.author.tag} (${msg.author.id})` : 'Inconnu';
    let content = msg.content || '';
    if (msg.embeds.length) content += ` [${msg.embeds.length} embed(s)]`;
    for (const att of msg.attachments.values()) content += `\n  📎 ${att.name} — ${att.url}`;
    lines.push(`[${time}] ${author} : ${content}`.trimEnd());
  }

  const buffer = Buffer.from(lines.join('\n'), 'utf8');
  const filename = `transcript-${channel.name}.txt`;
  return { buffer, filename };
}

module.exports = { generateTranscript };
