// Import de la bibliothèque chantiers de l'ancien logiciel, sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, Role, StatutChantier, TypeClient } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { categorieDepuis, dateExcel, statutDepuis, trouverPersonne } from './import.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let charge: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
const ids: Record<string, string> = {}

// Numéros de série Excel : 46185 = 2026-06-12, 45587 = 2024-10-21
const ENTETE = ['Code', 'Désignation', 'Créé le', 'Client', "Chargé d'Affaires", 'Conducteur Trx', 'Adresse', 'Démarrage', 'Livraison', 'Montant Marché']
const FICHIER = classeur([
  ENTETE,
  ['><', 'A NE PAS SUPPRIMER', 46049.04, 'A NE PAS SUPPRIMER', 'A NE PAS SUPPRIMER', '', '', '', '', '0.000'],
  ['CHT22-1805', '', 46050.04, 'A NE PAS SUPPRIMER', 'A NE PAS SUPPRIMER', '', '', 43472.04, 43472.04, '0.000'],
  ['CHT22-1807', 'CFA DAOUDA', 46224.08, 'A NE PAS SUPPRIMER', '', '', '', 46224.08, '', '0.000'],
  ['CHT21-1457', 'CONTRATS 2021 IFNOR', 46050.04, 'CABINET IFNOR', 'GANDEGA Kassa', '', '', 45587.08, 45587.08, '6664.360'],
  ['CHT26-2995', 'SUPPRESSION DU TUYAU DE CHAUFFAGE EN FAÇADE (COURETTE)', 46353.04, 'MESSIEURS LANGLOIS ET CIE', 'M TRAORE', 'HAMADY TRAORE', '12 rue X', 46185.08, '', '842.45'],
  ['CHT26-2930', 'RAVALEMENT FAÇADES COURS', 46289.08, '', 'Davis TOURE', 'MORIBA CAMARA', '', 99999, '', '0.000'],
  ['DEV 2', 'DEVIS DAVIS', 46099.04, 'A NE PAS SUPPRIMER', '', 'Davis TOURE', '', '', '', '0.000'],
])

beforeAll(async () => {
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.client.deleteMany()
  await prisma.utilisateur.deleteMany()
  const passwordHash = await hashPassword(PASSWORD)
  const u = (prenom: string, nom: string, role: Role) =>
    prisma.utilisateur.create({ data: { prenom, nom, email: `${prenom.toLowerCase()}@test.local`, role, passwordHash } })
  ids.mahamadou = (await u('Mahamadou', 'TRAORE', Role.CHARGE_AFFAIRES)).id
  ids.davis = (await u('Davis', 'TOURE', Role.CHARGE_AFFAIRES)).id
  ids.hamady = (await u('Hamady', '', Role.CONDUCTEUR)).id
  ids.kassa = (await u('Kassa', '', Role.ADCI)).id
  // Client déjà en base : retrouvé par son nom, pas recréé
  ids.ifnor = (await prisma.client.create({ data: { nom: 'Cabinet Ifnor', type: TypeClient.SYNDIC } })).id
  charge = request.agent(app)
  await charge.post('/api/auth/login').send({ email: 'davis@test.local', password: PASSWORD }).expect(200)
  conducteur = request.agent(app)
  await conducteur.post('/api/auth/login').send({ email: 'hamady@test.local', password: PASSWORD }).expect(200)
})

// Les autres fichiers de test vident les clients sans toucher aux chantiers : on ne laisse rien derrière soi
afterAll(async () => {
  await prisma.chantier.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

const envoyer = (agent: ReturnType<typeof request.agent>, chemin: string, fichier: Buffer) =>
  agent.post(chemin).set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(fichier)

describe('règles de lecture', () => {
  it('dates Excel, catégorie et statut', () => {
    expect(dateExcel('46185.08357638889')?.toISOString().slice(0, 10)).toBe('2026-06-12')
    expect(dateExcel('01/12/2026')?.toISOString().slice(0, 10)).toBe('2026-12-01')
    expect(categorieDepuis(null, 'SUPPRESSION DU TUYAU DE CHAUFFAGE EN FAÇADE')).toBe(Categorie.PLOMBERIE)
    expect(categorieDepuis(null, 'Refection du chéneau et des entre-deux lucarnes')).toBe(Categorie.COUVERTURE)
    expect(categorieDepuis(null, 'Ravalement des courettes')).toBe(Categorie.RAVALEMENT_PEINTURE)
    expect(categorieDepuis(null, "Travaux d'étanchéité.")).toBe(Categorie.ETANCHEITE)
    expect(categorieDepuis('PLOMBERIE RENOVATION', 'Réfection de la couverture')).toBe(Categorie.PLOMBERIE)
    expect(categorieDepuis(null, null)).toBe(Categorie.COUVERTURE)
    const j = (s: string) => new Date(`${s}T00:00:00Z`)
    const auj = j('2026-12-01')
    expect(statutDepuis(null, j('2026-01-01'), j('2026-02-01'), auj)).toBe(StatutChantier.TERMINE)
    expect(statutDepuis(null, j('2026-01-01'), null, auj)).toBe(StatutChantier.EN_COURS)
    expect(statutDepuis(null, j('2027-01-01'), null, auj)).toBe(StatutChantier.A_VENIR)
    expect(statutDepuis('Démarré', null, null, auj)).toBe(StatutChantier.EN_COURS)
    expect(statutDepuis('Archivé', null, null, auj)).toBe(StatutChantier.TERMINE)
  })

  it('rapproche les noms de l’ancien logiciel des utilisateurs', () => {
    const p = [
      { id: 'm', prenom: 'Mahamadou', nom: 'TRAORE' },
      { id: 'h', prenom: 'Hamady', nom: '' },
      { id: 'k', prenom: 'Kassa', nom: '' },
    ]
    expect(trouverPersonne('M TRAORE', p)).toBe('m')
    expect(trouverPersonne('HAMADY TRAORE', p)).toBe('h')
    expect(trouverPersonne('GANDEGA Kassa', p)).toBe('k')
    expect(trouverPersonne('MORIBA CAMARA', p)).toBeNull()
    expect(trouverPersonne(null, p)).toBeNull()
  })
})

describe('import des chantiers', () => {
  it('refusé aux conducteurs', async () => {
    expect((await envoyer(conducteur, '/api/chantiers/import?simulation=1', FICHIER)).status).toBe(403)
  })

  it('simulation : décrit l’import sans rien écrire', async () => {
    const r = await envoyer(charge, '/api/chantiers/import?simulation=1', FICHIER).expect(200)
    expect(r.body.data).toMatchObject({ simulation: true, total: 7, crees: 3, misAJour: 0, ignores: 4 })
    expect(r.body.data.erreurs.map((e: { ligne: number }) => e.ligne)).toEqual([2, 3, 4, 8])
    expect(r.body.data.notes.join('\n')).toMatch(/MESSIEURS LANGLOIS ET CIE/)
    expect(r.body.data.notes.join('\n')).toMatch(/MORIBA CAMARA/)
    expect(await prisma.chantier.count()).toBe(0)
    expect(await prisma.client.count()).toBe(1)
  })

  it('import : crée les chantiers, les clients manquants, et applique les valeurs par défaut', async () => {
    const r = await envoyer(charge, '/api/chantiers/import', FICHIER).expect(200)
    expect(r.body.data).toMatchObject({ simulation: false, crees: 3 })
    const ch = (numero: string) => prisma.chantier.findUniqueOrThrow({ where: { numero }, include: { client: true } })

    const a = await ch('CHT26-2995')
    expect(a).toMatchObject({
      designation: 'SUPPRESSION DU TUYAU DE CHAUFFAGE EN FAÇADE (COURETTE)',
      adresse: '12 rue X',
      categorie: Categorie.PLOMBERIE,
      statut: StatutChantier.EN_COURS,
      chargeAffairesId: ids.mahamadou,
      conducteurId: ids.hamady,
      dateFin: null,
    })
    expect(a.client.nom).toBe('MESSIEURS LANGLOIS ET CIE')
    expect(a.montantMarcheHT?.toNumber()).toBe(842.45)

    const b = await ch('CHT21-1457')
    expect(b).toMatchObject({ clientId: ids.ifnor, chargeAffairesId: ids.kassa, statut: StatutChantier.TERMINE, adresse: 'À compléter' })

    const c = await ch('CHT26-2930')
    expect(c).toMatchObject({ categorie: Categorie.RAVALEMENT_PEINTURE, statut: StatutChantier.A_VENIR, conducteurId: null, montantMarcheHT: null })
    expect(c.client.nom).toBe('À COMPLÉTER')

    // Lu par le conducteur (tous les chantiers) : un chargé d'affaires ne voit que les siens
    const liste = (await conducteur.get('/api/chantiers').expect(200)).body.data
    expect(liste.find((x: { numero: string }) => x.numero === 'CHT26-2995')).toMatchObject({ designation: a.designation, conducteurId: ids.hamady, categorie: 'Plomberie' })
  })

  it('réimport : rien de nouveau ; une correction faite à la main est conservée', async () => {
    await prisma.chantier.update({ where: { numero: 'CHT26-2930' }, data: { categorie: Categorie.COUVERTURE, statut: StatutChantier.EN_COURS } })
    const r = await envoyer(charge, '/api/chantiers/import', FICHIER).expect(200)
    expect(r.body.data).toMatchObject({ crees: 0, misAJour: 0, inchanges: 3 })
    expect(await prisma.chantier.findUniqueOrThrow({ where: { numero: 'CHT26-2930' } })).toMatchObject({ categorie: Categorie.COUVERTURE, statut: StatutChantier.EN_COURS })
    expect(await prisma.client.count()).toBe(3)
  })
})
