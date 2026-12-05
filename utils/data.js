const fs = require('fs');
const path = require('path');

/*
  Par défaut, data.json est à la racine du projet (comportement habituel).
  Sur un hébergeur avec disque permanent (Railway), on le place dans le dossier du disque :
  variable DATA_FILE=/app/data/data.json
*/
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data.json');

/*
  Import des données existantes (une seule fois).
  Si un dossier "seed" est présent à la racine du projet, ses fichiers sont copiés sur le disque
  permanent, SANS jamais écraser un fichier qui existe déjà.
    seed/data.json        → DATA_FILE
    seed/avis/photo.jpg   → <dossier de DATA_FILE>/avis/photo.jpg
*/
function importSeed() {
  const seedDir = path.join(__dirname, '..', 'seed');
  if (!process.env.DATA_FILE || !fs.existsSync(seedDir)) return;
  const dataDir = path.dirname(DATA_FILE);

  const walk = (dir, rel = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const from = path.join(dir, entry.name);
      const relPath = path.join(rel, entry.name);
      if (entry.isDirectory()) {
        walk(from, relPath);
        continue;
      }
      if (entry.name.toLowerCase().endsWith('.txt')) continue; // notes explicatives
      const to = relPath === 'data.json' ? DATA_FILE : path.join(dataDir, relPath);
      if (fs.existsSync(to)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      console.log(`[DATA] Fichier importé : ${relPath}`);
    }
  };

  try {
    walk(seedDir);
  } catch (err) {
    console.error("[DATA] Import des données impossible :", err.message);
  }
}
importSeed();

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return {};
  }
}

// Écriture "atomique" : on écrit dans un fichier temporaire puis on le renomme,
// pour ne jamais laisser un data.json à moitié écrit si le programme s'arrête.
function saveData(data) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

module.exports = { loadData, saveData, DATA_FILE };
