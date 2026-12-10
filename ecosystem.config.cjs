// Configuration PM2 de l'API (utilisée par le workflow de déploiement).
// PM2_APP donne le nom du processus : gd-gest-api en production, gd-gest-api-staging en staging.
// Le port et la base viennent du .env du dossier (cwd).
module.exports = {
  apps: [
    {
      name: process.env.PM2_APP || 'gd-gest-api',
      cwd: __dirname,
      script: 'dist/index.js',
      // fork, pas cluster : le mode cluster plante au démarrage avec une API en ES modules + --env-file.
      exec_mode: 'fork',
      node_args: '--env-file=.env --enable-source-maps',
      // 300M faisait redémarrer l'API en pleine journée (listes de 1 500 factures / devis) : Nginx répondait 502
      // le temps du redémarrage. Garde-fou seulement contre une fuite.
      max_memory_restart: '900M',
    },
  ],
}
