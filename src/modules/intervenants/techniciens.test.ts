// Fiche technicien : informations, suivi administratif, documents, commentaires, feuilles d'heures, compteur et alertes.
import { compteur, coutEquipe, coutHoraire, echeances, periodes, soldeRecuperation, type HeureTechnicien } from '@gd/shared/techniciens'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { TYPE_ALERTE, verifierEcheances } from './alertes.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
type Agent = ReturnType<typeof request.agent>
let direction: Agent
let conducteur: Agent
let adci: Agent
let id = ''

beforeAll(async () => {
  await prisma.notification.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.intervenant.deleteMany()
  await prisma.client.deleteMany()
  await prisma.utilisateur.deleteMany()
  const passwordHash = await hashPassword(PASSWORD)
  const agent = async (prenom: string, role: Role) => {
    await prisma.utilisateur.create({ data: { prenom, nom: 'TEST', email: `${prenom}@test.local`, role, passwordHash } })
    const a = request.agent(app)
    await a.post('/api/auth/login').send({ email: `${prenom}@test.local`, password: PASSWORD }).expect(200)
    return a
  }
  direction = await agent('direction', Role.DIRECTION)
  conducteur = await agent('conducteur', Role.CONDUCTEUR)
  adci = await agent('adci', Role.ADCI)
})

afterAll(async () => {
  await prisma.intervention.deleteMany()
  await prisma.intervenant.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

describe('fiche technicien', () => {
  it('création avec informations générales, véhicule et suivi administratif', async () => {
    const t = (
      await direction
        .post('/api/intervenants')
        .send({
          nom: 'TRAORE Hamady',
          pseudo: 'Hamady',
          poste: 'Chef d’équipe',
          specialites: ['Plomberie', 'Couverture'],
          societe: 'G.D. Couverture',
          email: 'hamady@test.fr',
          dateEntree: '2024-03-01',
          vehiculeType: 'Kangoo',
          vehiculeImmatriculation: 'AB-123-CD',
          heuresHebdo: 35,
          dateNaissance: '1990-05-04',
          titreSejourExpiration: '2026-12-20',
          visiteMedicaleProchaine: '2026-11-15',
        })
        .expect(201)
    ).body.data
    id = t.id
    expect(t).toMatchObject({ pseudo: 'Hamady', poste: 'Chef d’équipe', vehiculeImmatriculation: 'AB-123-CD', heuresHebdo: 35, dateEntree: '2024-03-01' })
    expect(t.dateNaissance).toBeUndefined()
    expect((await conducteur.patch(`/api/intervenants/${id}`).send({ pseudo: 'X' })).status).toBe(403)
  })

  it('données administratives et documents : direction seulement', async () => {
    const pourDirection = (await direction.get(`/api/intervenants/${id}/fiche`).expect(200)).body.data
    expect(pourDirection.administratif).toMatchObject({ dateNaissance: '1990-05-04', titreSejourExpiration: '2026-12-20' })
    expect(pourDirection.documents).toEqual([])
    const pourConducteur = (await conducteur.get(`/api/intervenants/${id}/fiche`).expect(200)).body.data
    expect(pourConducteur.administratif).toBeNull()
    expect(pourConducteur.documents).toBeNull()
    // Nombre d'alertes dans la liste : direction seulement
    const liste = (await direction.get('/api/intervenants').expect(200)).body.data
    expect(typeof liste[0].alertes).toBe('number')
    expect((await conducteur.get('/api/intervenants').expect(200)).body.data[0].alertes).toBeUndefined()
  })

  it('habilitations et documents', async () => {
    const h = (await direction.post(`/api/intervenants/${id}/habilitations`).send({ libelle: 'B1V', dateExpiration: '2027-01-10' }).expect(201)).body.data
    expect(h).toMatchObject({ libelle: 'B1V', dateExpiration: '2027-01-10' })
    await direction.patch(`/api/intervenants/${id}/habilitations/${h.id}`).send({ dateExpiration: '2026-12-05' }).expect(200)
    expect((await conducteur.post(`/api/intervenants/${id}/habilitations`).send({ libelle: 'X' })).status).toBe(403)

    const d = (
      await direction.post(`/api/intervenants/${id}/documents`).set('X-Nom-Fichier', encodeURIComponent('titre séjour.pdf')).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4 test')).expect(201)
    ).body.data
    expect(d).toMatchObject({ nom: 'titre séjour.pdf', type: 'application/pdf' })
    const r = await direction.get(`/api/intervenants/${id}/documents/${d.id}`).expect(200)
    expect(r.headers['content-type']).toMatch(/pdf/)
    expect((await conducteur.get(`/api/intervenants/${id}/documents/${d.id}`)).status).toBe(403)
    await direction.delete(`/api/intervenants/${id}/documents/${d.id}`).expect(200)
  })

  it('commentaires : auteur et date enregistrés, retrait par l’auteur ou la direction', async () => {
    const c = (await conducteur.post(`/api/intervenants/${id}/commentaires`).send({ theme: 'Qualité du travail', texte: 'Travail soigné' }).expect(201)).body.data
    expect(c).toMatchObject({ theme: 'Qualité du travail', auteur: 'conducteur TEST' })
    expect(c.createdAt).toBeTruthy()
    expect((await adci.post(`/api/intervenants/${id}/commentaires`).send({ theme: 'Rendement', texte: 'x' })).status).toBe(403)
    await direction.post(`/api/intervenants/${id}/commentaires`).send({ theme: 'Axes d’amélioration', texte: 'Ponctualité' }).expect(201)
    const fiche = (await conducteur.get(`/api/intervenants/${id}/fiche`).expect(200)).body.data
    expect(fiche.commentaires.map((x: { theme: string }) => x.theme)).toEqual(['Axes d’amélioration', 'Qualité du travail'])
    const autre = fiche.commentaires[0].id
    expect((await conducteur.delete(`/api/intervenants/${id}/commentaires/${autre}`)).status).toBe(403)
    await conducteur.delete(`/api/intervenants/${id}/commentaires/${c.id}`).expect(200)
  })

  it('feuilles d’heures : saisie, limite de 24 h, validation, verrouillage', async () => {
    const h1 = (await conducteur.post(`/api/intervenants/${id}/heures`).send({ date: '2026-11-02', heures: 9, nature: 'Productive' }).expect(201)).body.data
    expect(h1).toMatchObject({ heures: 9, nature: 'Productive', validee: false, saisiePar: 'conducteur TEST' })
    await conducteur.post(`/api/intervenants/${id}/heures`).send({ date: '2026-11-02', heures: 16, nature: 'Non productive' }).expect(400)
    const h2 = (await conducteur.post(`/api/intervenants/${id}/heures`).send({ date: '2026-11-03', heures: 7, nature: 'Absence', commentaire: 'Maladie' }).expect(201)).body.data
    expect((await conducteur.post('/api/intervenants/heures/validation').send({ ids: [h1.id], validee: true })).status).toBe(403)
    const v = (await direction.post('/api/intervenants/heures/validation').send({ ids: [h1.id, h2.id], validee: true }).expect(200)).body.data
    expect(v.every((x: { validee: boolean; validePar: string }) => x.validee && x.validePar === 'direction TEST')).toBe(true)
    expect((await conducteur.patch(`/api/intervenants/heures/${h1.id}`).send({ heures: 8 })).status).toBe(409)
    expect((await conducteur.delete(`/api/intervenants/heures/${h1.id}`)).status).toBe(409)
    await direction.post('/api/intervenants/heures/validation').send({ ids: [h1.id], validee: false }).expect(200)
    expect((await conducteur.patch(`/api/intervenants/heures/${h1.id}`).send({ heures: 8 }).expect(200)).body.data.heures).toBe(8)
  })

  it('heures prévues : part du technicien sur les interventions de son équipe', async () => {
    const client = await prisma.client.create({ data: { nom: 'Client test' } })
    const autre = await prisma.intervenant.create({ data: { nom: 'Autre', specialites: [] } })
    await prisma.intervention.create({
      data: {
        numero: 'INT-T1',
        categorie: 'PLOMBERIE',
        clientId: client.id,
        adresse: '1 rue',
        descriptif: '',
        commentaires: '',
        technicienId: id,
        equipe: { connect: [{ id }, { id: autre.id }] },
        heuresPrevues: 10,
        datePassage: new Date('2026-11-04T00:00:00Z'),
      },
    })
    const fiche = (await direction.get(`/api/intervenants/${id}/fiche`).expect(200)).body.data
    expect(fiche.planifiees).toEqual([{ date: '2026-11-04', heures: 5, interventionId: expect.any(String), chantierId: null, numero: 'INT-T1' }])
  })

  it('alertes : une notification par palier, à la direction seulement, sans doublon', async () => {
    const n = await verifierEcheances('2026-12-01')
    // Titre de séjour (19 j), visite médicale (dépassée), habilitation B1V (4 j)
    expect(n).toBe(3)
    expect(await verifierEcheances('2026-12-01')).toBe(0)
    const notifs = await prisma.notification.findMany({ where: { type: TYPE_ALERTE }, include: { utilisateur: true } })
    expect(notifs.every((x) => x.utilisateur.role === Role.DIRECTION)).toBe(true)
    expect(notifs.map((x) => x.titre).sort()).toEqual([
      'TRAORE Hamady : Habilitation B1V à échéance dans moins de 30 jours',
      'TRAORE Hamady : Titre de séjour à échéance dans moins de 30 jours',
      'TRAORE Hamady : Visite médicale expiré(e) depuis le 15/11/2026',
    ])
  })
})

describe('contrat et coût', () => {
  it('contrat enregistré par la direction ; taux visibles selon le rôle ; une modification partielle garde le contrat', async () => {
    const t = (
      await direction
        .patch(`/api/intervenants/${id}`)
        .send({ contrat: 'CDI', categorieSalarie: 'Ouvrier', qualification: 'Compagnon professionnel - N3P1', tauxBrut: 20, coefCharge: 1.5, prixVente: 87.5, panier: 14 })
        .expect(200)
    ).body.data
    // 20 × 1,5 = 30 €/h, plus 14 € de panier sur 7 h = 32 €/h
    expect(t).toMatchObject({ contrat: { contrat: 'CDI', modeTarif: 'Horaire', tauxBrut: 20, coefCharge: 1.5, prixVente: 87.5, panier: 14 }, coutHoraire: 32, venteHoraire: 87.5 })
    expect((await direction.patch(`/api/intervenants/${id}`).send({ telephone: '0600000000' }).expect(200)).body.data.contrat).toMatchObject({ contrat: 'CDI', tauxBrut: 20 })
    await prisma.utilisateur.create({ data: { prenom: 'charge', nom: 'TEST', email: 'charge@test.local', role: Role.CHARGE_AFFAIRES, passwordHash: await hashPassword(PASSWORD) } })
    const charge = request.agent(app)
    await charge.post('/api/auth/login').send({ email: 'charge@test.local', password: PASSWORD }).expect(200)
    const vu = (await charge.get('/api/intervenants').expect(200)).body.data.find((x: { id: string }) => x.id === id)
    expect(vu).toMatchObject({ coutHoraire: 32, venteHoraire: 87.5 })
    expect(vu.contrat).toBeUndefined()
    const parConducteur = (await conducteur.get('/api/intervenants').expect(200)).body.data.find((x: { id: string }) => x.id === id)
    expect(parConducteur.coutHoraire).toBeUndefined()
    await direction.patch(`/api/intervenants/${id}`).send({ modeTarif: 'Mensuel' }).expect(400)
  })

  it('coût horaire au jour et coût d’une équipe', () => {
    const base = { contrat: null, categorieSalarie: null, qualification: null, qualificationComplement: null, nature: null, prixVente: null, panier: null, panierComplementaire: null, transport: null }
    expect(coutHoraire({ ...base, modeTarif: 'Journalier', tauxBrut: 280, coefCharge: null }, 35)).toBe(40)
    expect(coutHoraire({ ...base, modeTarif: 'Horaire', tauxBrut: null, coefCharge: 2 }, 35)).toBeNull()
    const e = coutEquipe(
      [
        { id: 'a', nom: 'A', coutHoraire: 30, venteHoraire: 60, heuresJour: 7 },
        { id: 'b', nom: 'B', coutHoraire: 40, venteHoraire: 80, heuresJour: 7 },
        { id: 'c', nom: 'C', coutHoraire: null, venteHoraire: null, heuresJour: 7 },
      ],
      30,
    )
    // 10 h chacun : 300 + 400 ; C sans taux
    expect(e).toMatchObject({ heure: 70, jour: 490, prevu: 700, vente: null, manquants: ['C'] })
  })
})

describe('compteur d’heures', () => {
  const ligne = (date: string, heures: number, nature: HeureTechnicien['nature'], validee = true): HeureTechnicien => ({
    id: date + nature,
    intervenantId: 't',
    date,
    heures,
    nature,
    interventionId: null,
    chantierId: null,
    commentaire: null,
    saisiePar: null,
    validee,
    validePar: null,
  })
  const base = { heuresHebdo: 35, dateEntree: null }

  it('contrat, heures travaillées, supplémentaires par semaine, absences, productivité', () => {
    // Semaine du 2 au 8 novembre 2026 : 4 × 9 h productives + 4 h non productives = 40 h → 5 h sup.
    const heures = [
      ligne('2026-11-02', 9, 'Productive'),
      ligne('2026-11-03', 9, 'Productive'),
      ligne('2026-11-04', 9, 'Productive'),
      ligne('2026-11-05', 9, 'Productive'),
      ligne('2026-11-06', 4, 'Non productive'),
      ligne('2026-11-09', 7, 'Absence'),
      ligne('2026-11-10', 3, 'Récupération'),
      ligne('2026-11-11', 8, 'Productive', false), // non validée : ignorée
    ]
    const c = compteur(base, heures, [{ date: '2026-11-04', heures: 5, interventionId: 'i', chantierId: null, numero: 'n' }], '2026-11-02', '2026-11-15')
    expect(c).toMatchObject({ contractuelles: 70, planifiees: 5, travaillees: 40, productives: 36, nonProductives: 4, supplementaires: 5, absences: 7, recuperationsPrises: 3 })
    expect(c.tauxProductivite).toBeCloseTo(0.9)
    expect(soldeRecuperation(base, heures, '2026-11-30')).toBe(2)
  })

  it('pas de contrat avant la date d’entrée ; périodes mois et semaines', () => {
    expect(compteur({ heuresHebdo: 35, dateEntree: '2026-11-09' }, [], [], '2026-11-02', '2026-11-15').contractuelles).toBe(35)
    expect(periodes(2026, 'mois')).toHaveLength(12)
    expect(periodes(2026, 'mois')[1]).toMatchObject({ debut: '2026-02-01', fin: '2026-02-28' })
    const s = periodes(2026, 'semaine')
    expect(s[0]).toMatchObject({ libelle: 'S1', debut: '2025-12-29' })
    expect(s).toHaveLength(53)
  })

  it('échéances : dépassée, urgente, proche, sans alerte', () => {
    const e = echeances(
      { titreSejourExpiration: '2026-11-30', autorisationTravailExpiration: '2026-12-20', visiteMedicaleProchaine: '2027-01-20' },
      [{ libelle: 'CACES', dateExpiration: '2027-06-01' }],
      '2026-12-01',
    )
    expect(e.map((x) => [x.objet, x.niveau])).toEqual([
      ['Titre de séjour', 'expiree'],
      ['Autorisation de travail', 'urgente'],
      ['Visite médicale', 'proche'],
      ['Habilitation CACES', 'ok'],
    ])
  })
})
