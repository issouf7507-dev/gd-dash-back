// Import de la liste des devis de l'ancien logiciel, sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, ResultatDevis, Role, StatutADCI } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { decouperSite, etapeDepuis } from './import.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let adci: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
const ids: Record<string, string> = {}

// 46185 = 12/06/2026
const ENTETE = ['Date', '', 'Statut', 'Etat', 'N°Devis', 'Service', 'Site', 'Désignation', 'Client', 'Etablissement', "Chargé d'Affaires", 'Conducteur Trx', 'Désignation Chantier', 'Désignation Affaire', 'Montant HT', 'Date Question', 'Chantier', 'Affaire', 'Date Remise', 'Date Relance', 'Créé le', 'Créateur', 'Référence/Objet', 'Activité']
const ligne = (o: Partial<Record<string, string | number>>) => ENTETE.map((h) => o[h] ?? '')
const FICHIER = classeur([
  ENTETE,
  ligne({ Date: 46185.04, Statut: 'Accepté', Etat: 'GAGNE', 'N°Devis': 'DGD26-0001', Service: 'PLOMBERIE', Site: '18 Rue Yvart, 75015 Paris, France', Désignation: 'Remplacement colonne EF', Client: 'Cabinet Ifnor', "Chargé d'Affaires": 'M TRAORE', 'Conducteur Trx': 'A NE PAS SUPPRIMER', 'Montant HT': '1250.5', Chantier: 'CHT26-0100', 'Date Remise': '10/06/26 00:00', 'Référence/Objet': 'OS 123', Activité: 'PLOMBERIE REPARATION' }),
  ligne({ Date: 46185.04, Statut: 'Expédié', Etat: 'Envoyer', 'N°Devis': 'DGD26-0002', Service: '', Site: 'SARL EXPERTISA', Désignation: 'Réfection de la couverture', Client: 'NOUVEAU SYNDIC', 'Conducteur Trx': 'HAMADY TRAORE', 'Montant HT': '0' }),
  ligne({ Date: 46185.04, Statut: 'Chiffré', Etat: 'OK TRAORE', 'N°Devis': 'DGD26-0003', Service: 'ETANCHEITE', Site: '1 rue A 75001 PARIS', Désignation: 'Terrasse', Client: 'NOUVEAU SYNDIC' }),
  ligne({ Date: 46185.04, Statut: 'Chiffré', Etat: 'Annuler', 'N°Devis': 'DGD26-0004', Service: 'RAVALEMENT ', Site: '2 rue B 75002 PARIS', Désignation: 'Ravalement', Client: '' }),
  ligne({ Date: 46185.04, Statut: 'Chiffré', Etat: 'ENCOURS', 'N°Devis': '', Client: 'X' }),
  ligne({ Date: 46185.04, Statut: 'Brouillon', Etat: 'ENCOURS', 'N°Devis': 'DGD26-0001', Client: 'Doublon' }),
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
  ids.traore = (await prisma.utilisateur.create({ data: { prenom: 'Mahamadou', nom: 'TRAORE', email: 'traore@test.local', role: Role.CHARGE_AFFAIRES, passwordHash } })).id
  ids.hamady = (await prisma.utilisateur.create({ data: { prenom: 'Hamady', nom: '', email: 'hamady@test.local', role: Role.CONDUCTEUR, passwordHash } })).id
  await prisma.utilisateur.create({ data: { prenom: 'Kassa', nom: 'ADCI', email: 'adci@test.local', role: Role.ADCI, passwordHash } })
  ids.ifnor = (await prisma.client.create({ data: { nom: 'CABINET IFNOR' } })).id
  ids.chantier = (await prisma.chantier.create({ data: { numero: 'CHT26-0100', devisNumeros: [], adresse: '1 rue', clientId: ids.ifnor, categorie: 'PLOMBERIE', equipes: '' } })).id
  adci = request.agent(app)
  await adci.post('/api/auth/login').send({ email: 'adci@test.local', password: PASSWORD }).expect(200)
  conducteur = request.agent(app)
  await conducteur.post('/api/auth/login').send({ email: 'hamady@test.local', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await prisma.chantier.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

const envoyer = (agent: ReturnType<typeof request.agent>, chemin: string, fichier: Buffer) =>
  agent.post(chemin).set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(fichier)

describe('règles de lecture', () => {
  it('site découpé en adresse, code postal et commune', () => {
    expect(decouperSite('69 Rue La Boétie75008 Paris')).toEqual({ adresse: '69 Rue La Boétie', codePostal: '75008', ville: 'Paris' })
    expect(decouperSite('18 Rue Yvart, 75015 Paris, France')).toEqual({ adresse: '18 Rue Yvart', codePostal: '75015', ville: 'Paris' })
    expect(decouperSite('SARL EXPERTISA')).toEqual({ adresse: 'SARL EXPERTISA', codePostal: null, ville: null })
    expect(decouperSite(null).adresse).toBe('À compléter')
  })

  it('statut et état de l’ancien logiciel', () => {
    const d = new Date('2026-06-12T00:00:00Z')
    expect(etapeDepuis('Chiffré', 'GAGNE', d, null)).toMatchObject({ statutADCI: StatutADCI.ENVOYE, resultat: ResultatDevis.ACCEPTE })
    expect(etapeDepuis('Perdu', 'PERDU', d, null)).toMatchObject({ statutADCI: StatutADCI.ENVOYE, resultat: ResultatDevis.REFUSE })
    expect(etapeDepuis('Expédié', 'Annuler', d, null)).toMatchObject({ statutADCI: StatutADCI.ANNULE, resultat: ResultatDevis.SANS_SUITE })
    expect(etapeDepuis('Chiffré', 'OK Kassa', d, null)).toMatchObject({ statutADCI: StatutADCI.VALIDE, valideLe: d })
    expect(etapeDepuis('À valider', 'ENCOURS', d, null)).toMatchObject({ statutADCI: StatutADCI.EN_ATTENTE_VALIDATION })
    expect(etapeDepuis('Brouillon', 'ENCOURS', d, null)).toMatchObject({ statutADCI: StatutADCI.NON_TRAITE, envoyeLe: null })
  })
})

describe('import des devis', () => {
  it('refusé aux conducteurs ; simulation sans rien écrire', async () => {
    expect((await envoyer(conducteur, '/api/devis/import?simulation=1', FICHIER)).status).toBe(403)
    const r = await envoyer(adci, '/api/devis/import?simulation=1', FICHIER).expect(200)
    expect(r.body.data).toMatchObject({ simulation: true, total: 6, crees: 4, ignores: 2 })
    expect(r.body.data.notes.join('\n')).toMatch(/NOUVEAU SYNDIC/)
    expect(await prisma.devis.count()).toBe(0)
  })

  it('crée les devis avec leur étape, leur client et leur chantier', async () => {
    await envoyer(adci, '/api/devis/import', FICHIER).expect(200)
    const d = (numero: string) => prisma.devis.findUniqueOrThrow({ where: { numero }, include: { client: true } })
    const a = await d('DGD26-0001')
    expect(a).toMatchObject({
      clientId: ids.ifnor,
      categorie: Categorie.PLOMBERIE,
      adresse: '18 Rue Yvart',
      codePostal: '75015',
      ville: 'Paris',
      descriptif: 'Remplacement colonne EF',
      statutADCI: StatutADCI.ENVOYE,
      resultat: ResultatDevis.ACCEPTE,
      conducteurId: ids.traore,
    })
    expect(a.montantHT?.toNumber()).toBe(1250.5)
    expect(a.envoyeLe?.toISOString().slice(0, 10)).toBe('2026-06-10')
    expect(a.dateReception?.toISOString().slice(0, 10)).toBe('2026-06-12')
    expect(a.commentaires).toContain('Objet : OS 123')
    const b = await d('DGD26-0002')
    expect(b).toMatchObject({ statutADCI: StatutADCI.ENVOYE, resultat: ResultatDevis.EN_ATTENTE, montantHT: null, conducteurId: ids.hamady, categorie: Categorie.COUVERTURE })
    expect(b.client.nom).toBe('NOUVEAU SYNDIC')
    expect(await d('DGD26-0003')).toMatchObject({ statutADCI: StatutADCI.VALIDE, categorie: Categorie.ETANCHEITE })
    const c = await d('DGD26-0004')
    expect(c).toMatchObject({ statutADCI: StatutADCI.ANNULE, categorie: Categorie.RAVALEMENT_PEINTURE })
    expect(c.client.nom).toBe('À COMPLÉTER')
    expect((await prisma.chantier.findUniqueOrThrow({ where: { id: ids.chantier } })).devisNumeros).toEqual(['DGD26-0001'])
  })

  it('réimport : complète sans faire reculer ce qui a avancé dans l’application', async () => {
    // Dans l'application, DGD26-0003 a depuis été envoyé ; dans le fichier il est encore « Chiffré OK »
    await prisma.devis.update({ where: { numero: 'DGD26-0003' }, data: { statutADCI: StatutADCI.ENVOYE } })
    const r = await envoyer(adci, '/api/devis/import', FICHIER).expect(200)
    expect(r.body.data).toMatchObject({ crees: 0, misAJour: 0, inchanges: 4 })
    expect((await prisma.devis.findUniqueOrThrow({ where: { numero: 'DGD26-0003' } })).statutADCI).toBe(StatutADCI.ENVOYE)
    expect(await prisma.client.count()).toBe(3)
  })
})
