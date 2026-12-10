// Import de la liste des interventions de l'ancien logiciel, sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, Planification, Role, StatutADCI, TypeClient } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { etapeDepuis, lireInterventions } from './import.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let adci: ReturnType<typeof request.agent>
let charge: ReturnType<typeof request.agent>
const ids: Record<string, string> = {}

// 46096 = 2026-03-15, 46070 = 2026-02-17
const ENTETE = ['Type', 'Code', 'Etat', 'Date Prévisionnelle', 'Client Désignation', 'Site Client Designation', 'Ville', 'Etablissement', 'Contrat Code', 'Métier', 'Motif', 'Dernier Passage']
const FICHIER = classeur([
  ENTETE,
  // Déjà saisie dans l'application : seulement complétée
  ['', 'INT26-0200', 'Facturée', 46096.04, 'CABINET IFNOR', '', 'PARIS', 'G.D. COUVERTURE', '', 'COUVERTURE', '', '2026-03-15T08:00:00'],
  ['', 'INT-2602002', 'Facturée', 46070.04, 'FONCIA COLOMBES', '18-20 RUE ROGER BACON 75017 PARIS', 'PARIS', 'G.D. COUVERTURE', '', 'COUVERTURE', 'RECHERCHE DE FUITE', ''],
  ['', 'INT-2602004', 'Clôturée', 46070.04, 'CABINET IFNOR', 'Adresse de Facturation', 'PARIS', 'G.D. COUVERTURE', 'CT-260007', 'PLOMBERIE', '', '2026-02-17T07:00:00'],
  ['', 'INT-2602005', 'Non Planifiée', 46070.04, '', 'Site défaut', '', 'G.D. COUVERTURE', 'CT-269999', 'MAINTENANCE CHAUFFERIE', '', ''],
  ['', 'INT26-0300', 'Annulée', 46070.04, 'CABINET IFNOR', '2 rue X', 'PARIS', 'G.D. COUVERTURE', '', 'ETANCHEITE', '', ''],
  ['', '', 'Planifiée', '', '', '', '', '', '', '', '', ''],
])

beforeAll(async () => {
  await prisma.contrat.deleteMany()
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
  await u('Kassa', 'GANDEGA', Role.ADCI)
  await u('Davis', 'TOURE', Role.CHARGE_AFFAIRES)
  ids.ifnor = (await prisma.client.create({ data: { nom: 'Cabinet Ifnor', type: TypeClient.SYNDIC, adresse: '5 rue Client', codePostal: '75008', ville: 'Paris' } })).id
  ids.contrat = (await prisma.contrat.create({ data: { numero: 'CT-260007', clientId: ids.ifnor } })).id
  ids.existante = (
    await prisma.intervention.create({
      data: { numero: 'INT26-0200', categorie: Categorie.COUVERTURE, clientId: ids.ifnor, adresse: 'Saisie dans l’appli', descriptif: 'Saisi', commentaires: '' },
    })
  ).id
  // Facture importée qui cite une intervention
  const ch = await prisma.chantier.create({ data: { numero: 'CHT26-0001', devisNumeros: [], adresse: 'x', clientId: ids.ifnor, categorie: Categorie.COUVERTURE, equipes: '' } })
  await prisma.facture.create({
    data: { numero: 'FGD26-0001', chantierId: ch.id, situation: 'Facture', dateFacture: new Date('2026-03-01'), montantTTC: 100, infosImport: { designation: 'Facturation Intervention INT-2602002' } },
  })
  adci = request.agent(app)
  await adci.post('/api/auth/login').send({ email: 'kassa@test.local', password: PASSWORD }).expect(200)
  charge = request.agent(app)
  await charge.post('/api/auth/login').send({ email: 'davis@test.local', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await prisma.intervention.deleteMany()
  await prisma.contrat.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

const envoyer = (agent: ReturnType<typeof request.agent>, chemin: string) => agent.post(chemin).set('Content-Type', 'application/octet-stream').send(FICHIER)

describe('lecture du fichier', () => {
  it('états, dates, site générique et catégorie', () => {
    expect(etapeDepuis('Facturée')).toMatchObject({ statutADCI: StatutADCI.FACTURE, planification: Planification.PLANIFIE })
    expect(etapeDepuis('Clôturée')).toMatchObject({ statutADCI: StatutADCI.TERMINE })
    expect(etapeDepuis('Annulée')).toMatchObject({ statutADCI: StatutADCI.ANNULE, planification: Planification.ANNULE })
    expect(etapeDepuis('Non Planifiée')).toMatchObject({ statutADCI: StatutADCI.NON_TRAITE, planification: Planification.A_PLANIFIER, avecDate: false })
    expect(etapeDepuis('Réalisée')).toMatchObject({ statutADCI: StatutADCI.NON_TRAITE, planification: Planification.PLANIFIE })

    const { lignes, erreurs } = lireInterventions(FICHIER)
    expect(lignes.map((l) => l.numero)).toEqual(['INT26-0200', 'INT-2602002', 'INT-2602004', 'INT-2602005', 'INT26-0300'])
    expect(erreurs).toHaveLength(1)
    const [, fuite, cloturee, nonPlanifiee] = lignes
    expect(fuite).toMatchObject({ adresse: '18-20 RUE ROGER BACON 75017 PARIS', descriptif: 'RECHERCHE DE FUITE', categorie: Categorie.COUVERTURE })
    // Pas de dernier passage : date prévisionnelle
    expect(fuite.datePassage?.toISOString().slice(0, 10)).toBe('2026-02-17')
    expect(cloturee).toMatchObject({ adresse: null, contratCode: 'CT-260007', categorie: Categorie.PLOMBERIE })
    expect(nonPlanifiee).toMatchObject({ datePassage: null, client: null, categorie: Categorie.PLOMBERIE })
  })
})

describe('dates vides de l’ancien logiciel', () => {
  it('« 0001-01-01 » ou un passage vide ne deviennent pas le 01/01/1', () => {
    const { lignes } = lireInterventions(
      classeur([
        ENTETE,
        ['', 'INT26-0690', 'Planifiée', '', 'ATRIUM GESTION PARIS 16', '20 AVENUE DE MOZART 75016 PARIS', 'PARIS', 'G.D. COUVERTURE', '', 'PLOMBERIE', 'fuite', '0001-01-01T00:00:00'],
        ['', 'INT26-0691', 'Planifiée', '0', 'ATRIUM GESTION', '1 rue X 75016 PARIS', 'PARIS', 'G.D. COUVERTURE', '', 'PLOMBERIE', 'fuite', ''],
      ]),
    )
    expect(lignes.map((l) => l.datePassage)).toEqual([null, null])
  })
})

describe('POST /api/interventions/import', () => {
  it('est refusé aux chargés d’affaires (comme la saisie des interventions)', async () => {
    await envoyer(charge, '/api/interventions/import?simulation=1').expect(403)
  })

  it('simulation puis import', async () => {
    const sim = (await envoyer(adci, '/api/interventions/import?simulation=1').expect(200)).body.data
    expect(sim).toMatchObject({ simulation: true, total: 6, crees: 4, misAJour: 1, ignores: 1 })
    expect(await prisma.intervention.count()).toBe(1)

    await envoyer(adci, '/api/interventions/import').expect(200)
    const liste = (await adci.get('/api/interventions').expect(200)).body.data as Record<string, unknown>[]
    const i = (n: string) => liste.find((x) => x.numero === n)!
    // Existante : avancée à Facturé et datée, rien d'autre ne change
    expect(i('INT26-0200')).toMatchObject({ statutADCI: 'Facturé', datePassage: '2026-03-15', adresse: 'Saisie dans l’appli', descriptif: 'Saisi' })
    expect(i('INT-2602002')).toMatchObject({ statutADCI: 'Facturé', planification: 'Planifié', numeroFacture: 'FGD26-0001', validation: 'Validée' })
    // Site générique : adresse du client ; contrat existant : rattachée
    expect(i('INT-2602004')).toMatchObject({ statutADCI: 'Terminé', adresse: '5 rue Client', codePostal: '75008', contratId: ids.contrat, categorie: 'Plomberie' })
    // Sans client : « À COMPLÉTER » ; contrat absent : code gardé
    expect(i('INT-2602005')).toMatchObject({ planification: 'À planifier', datePassage: null, adresse: 'À compléter', contratId: null, contratCode: 'CT-269999' })
    expect(i('INT26-0300')).toMatchObject({ statutADCI: 'Annulé', planification: 'Annulé' })
  })

  it('réimport : rien n’est dupliqué', async () => {
    const r = (await envoyer(adci, '/api/interventions/import').expect(200)).body.data
    expect(r).toMatchObject({ crees: 0, misAJour: 0, inchanges: 5 })
    expect(await prisma.intervention.count()).toBe(5)
  })

  it('le contrat créé ensuite reprend les interventions qui le citent', async () => {
    const c = (await adci.post('/api/contrats').send({ numero: 'CT-269999' }).expect(201)).body.data
    expect((await prisma.intervention.findUniqueOrThrow({ where: { numero: 'INT-2602005' } })).contratId).toBe(c.id)
  })
})
