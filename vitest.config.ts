import os from 'node:os'
import path from 'node:path'
import { defineConfig } from 'vitest/config'

// Les tests utilisent la base gd_test, avec les mêmes identifiants que server/.env
try {
  process.loadEnvFile('.env')
} catch {
  // CI : variables fournies par l'environnement
}
const testDbUrl = (process.env.DATABASE_URL ?? 'mysql://gd:gd@127.0.0.1:3306/gd').replace(/\/[^/?]+(\?|$)/, '/gd_test$1')

export default defineConfig({
  test: {
    environment: 'node',
    // Les tests d'intégration partagent la base gd_test : un fichier à la fois
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: testDbUrl,
      CORS_ORIGIN: 'http://localhost:5180',
      JWT_SECRET: 'secret-de-test-uniquement-pour-vitest-0123456789',
      IMPORT_MAIL_SOURCE: 'off',
      IMPORT_MAIL_AUTO: 'false',
      IMPORT_MAIL_STOCKAGE: path.join(os.tmpdir(), 'gd-test-imports'),
      // Jamais d'email réel pendant les tests, même si server/.env active l'envoi
      ENVOI_MAIL: 'off',
      AGENDA_SYNC: 'off',
      TICKETS_ENVOI: 'off',
      INVITATIONS_ENVOI: 'off',
      AFFECTATIONS_ENVOI: 'off',
      VALIDATIONS_ENVOI: 'off',
      PHOTOS_STOCKAGE: path.join(os.tmpdir(), 'gd-test-photos'),
      PIECES_INTERVENTIONS_STOCKAGE: path.join(os.tmpdir(), 'gd-test-pieces-interventions'),
      TECHNICIENS_DOCUMENTS_STOCKAGE: path.join(os.tmpdir(), 'gd-test-documents-techniciens'),
      DEVIS_STOCKAGE: path.join(os.tmpdir(), 'gd-test-devis'),
      FACTURES_STOCKAGE: path.join(os.tmpdir(), 'gd-test-factures'),
    },
  },
})
