// Correspondance des colonnes des imports Excel : en-têtes du fichier renvoyés quand une colonne indispensable manque,
// association à la main, correspondance retenue au vrai import et réappliquée au suivant. Sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { Role } from '../generated/prisma/client.ts'
import { hashPassword } from './password.ts'
import { prisma } from './prisma.ts'
import { synonymesAvec } from './correspondance.ts'
import { ecrireClasseur, type Cellule } from './xlsx-ecriture.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const EMAIL = 'direction-correspondance@test.local'
let agent: ReturnType<typeof request.agent>

const xlsx = (lignes: Cellule[][]) => ecrireClasseur([{ nom: 'Feuil1', lignes }])
const envoyer = (url: string, fichier: Buffer, correspondance?: Record<string, string | null>) => {
  const r = agent.post(url).set('Content-Type', 'application/octet-stream')
  if (correspondance) r.set('X-Correspondance', encodeURIComponent(JSON.stringify(correspondance)))
  return r.send(fichier)
}

async function nettoyer() {
  await prisma.fournisseur.deleteMany({ where: { code: { in: ['CORR-001', 'CORR-002'] } } })
  await prisma.correspondanceImport.deleteMany({ where: { type: 'fournisseurs' } })
  await prisma.utilisateur.deleteMany({ where: { email: EMAIL } })
}

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'Correspondance', email: EMAIL, role: Role.DIRECTION, passwordHash: await hashPassword(PASSWORD) } })
  agent = request.agent(app)
  await agent.post('/api/auth/login').send({ email: EMAIL, password: PASSWORD }).expect(200)
})
afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('correspondance des colonnes', () => {
  it('synonymes : champ associé à sa seule colonne, colonne retirée des autres champs, champ ignoré', () => {
    const s = synonymesAvec({ code: ['code', 'ref'], nom: ['nom', 'ref'], ville: ['ville'] }, { nom: 'Réf.', ville: null })
    expect(s).toEqual({ code: ['code'], nom: ['ref', 'nom'], ville: [] })
  })

  it('en-têtes renvoyés si la colonne indispensable manque, association à la main, correspondance retenue', async () => {
    const fichier = xlsx([
      ['Réf. interne', 'Dénomination sociale', 'Ville'],
      ['CORR-001', 'Correspondance Alpha', 'Paris'],
      ['CORR-002', 'Correspondance Beta', 'Lyon'],
    ])
    // « Dénomination sociale » n'est pas un nom connu : refus, avec les en-têtes du fichier pour les associer
    const refus = (await envoyer('/api/fournisseurs/import?simulation=1', fichier).expect(400)).body.error
    expect(refus.details.colonnes.entetes).toEqual(['Réf. interne', 'Dénomination sociale', 'Ville'])
    expect(refus.details.colonnes.champs.find((c: { champ: string }) => c.champ === 'nom')).toMatchObject({ obligatoire: true, colonne: null })

    // Associée à la main : lu ; la ville reste reconnue toute seule
    const choix = { code: 'Réf. interne', nom: 'Dénomination sociale' }
    const apercu = (await envoyer('/api/fournisseurs/import?simulation=1', fichier, choix).expect(200)).body.data
    expect(apercu).toMatchObject({ simulation: true, total: 2, crees: 2 })
    const colonne = (champ: string) => apercu.colonnes.champs.find((c: { champ: string }) => c.champ === champ).colonne
    expect([colonne('code'), colonne('nom'), colonne('ville')]).toEqual(['Réf. interne', 'Dénomination sociale', 'Ville'])
    // Une simulation ne retient rien
    expect(await prisma.correspondanceImport.count({ where: { type: 'fournisseurs' } })).toBe(0)

    // Vrai import : correspondance retenue pour tout le monde
    await envoyer('/api/fournisseurs/import', fichier, choix).expect(200)
    expect((await prisma.correspondanceImport.findUniqueOrThrow({ where: { type: 'fournisseurs' } })).colonnes).toEqual(choix)
    expect(await prisma.fournisseur.findUniqueOrThrow({ where: { code: 'CORR-002' } })).toMatchObject({ nom: 'Correspondance Beta', ville: 'Lyon' })

    // Import suivant sans rien préciser : la correspondance retenue s'applique
    const suivant = (await envoyer('/api/fournisseurs/import?simulation=1', fichier).expect(200)).body.data
    expect(suivant).toMatchObject({ crees: 0, inchanges: 2 })

    // Autre fichier, avec les en-têtes habituels : la correspondance retenue ne bloque pas la reconnaissance
    const habituel = xlsx([
      ['Code', 'Raison sociale', 'Commune'],
      ['CORR-001', 'Correspondance Alpha', 'Paris'],
    ])
    expect((await envoyer('/api/fournisseurs/import?simulation=1', habituel).expect(200)).body.data).toMatchObject({ total: 1, inchanges: 1 })

    // Colonne ignorée à la main
    const sansVille = (await envoyer('/api/fournisseurs/import?simulation=1', fichier, { ...choix, ville: null }).expect(200)).body.data
    expect(sansVille.colonnes.champs.find((c: { champ: string }) => c.champ === 'ville').colonne).toBeNull()
  })
})
