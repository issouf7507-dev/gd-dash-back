// Exigence E51 (section 7 bis) : habilitations « marges » et « coûts » appliquées par l'API, sur la base gd_test.
// Sans l'habilitation, aucune réponse ne contient de marge, de déboursé ni de coût, et une écriture ne les change pas.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { Role } from '../generated/prisma/client.ts'
import { hashPassword } from '../lib/password.ts'
import { prisma } from '../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const DOMAINE = '@marges.local'
const ids: Record<string, string> = {}
type Agent = ReturnType<typeof request.agent>
const agents: Record<string, Agent> = {}

const BUDGET = {
  avancement: 0.5,
  etude: { marche: 100_000, fournitures: 30_000, mainOeuvre: 40_000, heuresMO: 500 },
  avenants: {},
  engagement: {},
  realise: { '2026-11': { fournitures: 12_000 } },
}

const connecter = async (email: string) => {
  const a = request.agent(app)
  await a.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)
  return a
}

async function nettoyer() {
  await prisma.factureAchat.deleteMany({ where: { chantier: { numero: { startsWith: 'MARGES-' } } } })
  await prisma.chantier.deleteMany({ where: { numero: { startsWith: 'MARGES-' } } })
  await prisma.client.deleteMany({ where: { nom: { startsWith: 'MARGES ' } } })
  await prisma.intervenant.deleteMany({ where: { nom: { startsWith: 'MARGES ' } } })
  await prisma.auditLog.deleteMany({ where: { user: { email: { endsWith: DOMAINE } } } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: DOMAINE } } })
}

beforeAll(async () => {
  await nettoyer()
  const passwordHash = await hashPassword(PASSWORD)
  const cree = (prenom: string, role: Role, extra: { fonctions?: string[]; droits?: object } = {}) =>
    prisma.utilisateur.create({ data: { prenom, nom: 'TEST', email: `${prenom.toLowerCase()}${DOMAINE}`, role, passwordHash, ...extra } })
  // Direction sans fonction : toutes les habilitations métier (comme aujourd'hui)
  ids.direction = (await cree('Dora', Role.DIRECTION)).id
  // Chargé d'affaires métreur : coûts sans marges
  ids.metreur = (await cree('Mael', Role.CHARGE_AFFAIRES, { fonctions: ['metreur'] })).id
  // Chargé d'affaires assistant : ni marges, ni coûts, ni finances
  ids.assistant = (await cree('Anna', Role.CHARGE_AFFAIRES, { fonctions: ['assistant'] })).id
  // Admin à qui l'on a retiré les coûts
  ids.admin = (await cree('Adam', Role.ADMIN, { droits: { accordes: [], retires: ['couts'] } })).id
  for (const p of ['dora', 'mael', 'anna', 'adam']) agents[p] = await connecter(`${p}${DOMAINE}`)

  const client = await prisma.client.create({ data: { nom: 'MARGES CLIENT' } })
  ids.client = client.id
  const chantier = await prisma.chantier.create({
    data: {
      numero: 'MARGES-1',
      devisNumeros: [],
      adresse: '1 rue des Marges',
      clientId: client.id,
      categorie: 'COUVERTURE',
      equipes: '',
      // Les deux chargés d'affaires de test y ont accès (périmètre : chargé d'affaires ou conducteur)
      chargeAffairesId: ids.metreur,
      conducteurId: ids.assistant,
      montantMarcheHT: 100_000,
      deboursePrevu: 70_000,
      debourseReel: 12_000,
      budgetSousTraitance: 5_000,
      budgetAlloue: 70_000,
      heuresPrevues: 500,
      budget: BUDGET,
    },
  })
  ids.chantier = chantier.id
  ids.achat = (
    await prisma.factureAchat.create({
      data: { chantierId: chantier.id, fournisseurNom: 'MARGES FOURNISSEUR', numero: 'FA-1', dateFacture: new Date('2026-11-10'), poste: 'Fournitures', montantHT: 1000, montantTVA: 200, montantTTC: 1200 },
    })
  ).id
  ids.technicien = (
    await prisma.intervenant.create({ data: { nom: 'MARGES Technicien', specialites: [], tauxBrut: 15, coefCharge: 1.8, prixVente: 55, heuresHebdo: 35 } })
  ).id
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

const CHAMPS_MARGES = ['deboursePrevu', 'debourseReel', 'budgetSousTraitance', 'budget', 'budgetAlloue']

describe('habilitation « marges » appliquée par l’API (E51)', () => {
  it('avec le droit : déboursés et grille budgétaire renvoyés', async () => {
    const liste = (await agents.dora.get('/api/chantiers').expect(200)).body.data as Record<string, unknown>[]
    const c = liste.find((x) => x.id === ids.chantier)!
    expect(c).toMatchObject({ montantMarcheHT: 100_000, deboursePrevu: 70_000, debourseReel: 12_000, budgetSousTraitance: 5_000, budgetAlloue: 70_000 })
    expect(c.budget).toMatchObject({ etude: { marche: 100_000 } })
  })

  it('sans le droit : aucune marge ni déboursé dans la liste des chantiers, le marché reste', async () => {
    for (const agent of [agents.mael, agents.anna]) {
      const liste = (await agent.get('/api/chantiers').expect(200)).body.data as Record<string, unknown>[]
      const c = liste.find((x) => x.id === ids.chantier)!
      expect(c).toBeTruthy()
      for (const champ of CHAMPS_MARGES) expect(c[champ]).toBeNull()
      expect(c.montantMarcheHT).toBe(100_000)
      expect(c.heuresPrevues).toBe(500)
      // Rien de la grille (étude, réalisé, marge) ne transparaît ailleurs dans la réponse
      // (valeurs comparées une à une : un identifiant généré peut contenir ces chiffres)
      const valeurs = Object.values(c)
      expect(valeurs).not.toContain(70_000)
      expect(valeurs).not.toContain(12_000)
      expect(JSON.stringify(c)).not.toMatch(/"(etude|realise|engagement|margeNette)"/)
    }
  })

  it('sans le droit : une modification ne vide ni ne change les déboursés, la réponse les masque', async () => {
    const r = await agents.mael
      .patch(`/api/chantiers/${ids.chantier}`)
      .send({ designation: 'Réfection toiture', montantMarcheHT: 1, deboursePrevu: null, debourseReel: 1, budgetSousTraitance: null, budgetAlloue: null, budget: { avancement: 0, etude: {}, avenants: {}, engagement: {}, realise: {} } })
      .expect(200)
    expect(r.body.data.designation).toBe('Réfection toiture')
    // Le marché suit la grille budgétaire enregistrée : il ne change pas sans l'habilitation
    expect(r.body.data.montantMarcheHT).toBe(100_000)
    for (const champ of CHAMPS_MARGES) expect(r.body.data[champ]).toBeNull()
    const enBase = await prisma.chantier.findUniqueOrThrow({ where: { id: ids.chantier } })
    expect(Number(enBase.deboursePrevu)).toBe(70_000)
    expect(Number(enBase.debourseReel)).toBe(12_000)
    expect(Number(enBase.budgetSousTraitance)).toBe(5_000)
    expect(Number(enBase.budgetAlloue)).toBe(70_000)
    expect(enBase.budget).toMatchObject({ etude: { marche: 100_000, fournitures: 30_000 } })
  })

  it('sans le droit : création d’un chantier sans déboursés, réponse masquée', async () => {
    const r = await agents.mael
      .post('/api/chantiers')
      .send({ numero: 'MARGES-2', adresse: '2 rue des Marges', clientId: ids.client, categorie: 'Couverture', chargeAffairesId: ids.metreur, montantMarcheHT: 5000, deboursePrevu: 3000 })
      .expect(201)
    expect(r.body.data.deboursePrevu).toBeNull()
    expect(r.body.data.montantMarcheHT).toBe(5000)
    const enBase = await prisma.chantier.findUniqueOrThrow({ where: { id: r.body.data.id } })
    expect(enBase.deboursePrevu).toBeNull()
  })

  it('factures d’achat : montants masqués sans marges, coûts ni finances', async () => {
    const avecCouts = (await agents.mael.get(`/api/factures-achat?chantierId=${ids.chantier}`).expect(200)).body.data
    expect(avecCouts[0]).toMatchObject({ numero: 'FA-1', montantHT: 1000, montantTTC: 1200 })

    const sans = (await agents.anna.get(`/api/factures-achat?chantierId=${ids.chantier}`).expect(200)).body.data
    expect(sans[0]).toMatchObject({ numero: 'FA-1', fournisseurNom: 'MARGES FOURNISSEUR', montantHT: null, montantTVA: null, montantTTC: null })

    // Une modification (payée) ne touche pas aux montants, même envoyés
    const r = await agents.anna.patch(`/api/factures-achat/${ids.achat}`).send({ payee: true, montantTTC: 1 }).expect(200)
    expect(r.body.data).toMatchObject({ payee: true, montantTTC: null })
    expect(Number((await prisma.factureAchat.findUniqueOrThrow({ where: { id: ids.achat } })).montantTTC)).toBe(1200)
  })
})

describe('habilitation « coûts » appliquée par l’API (E51)', () => {
  it('coût horaire du technicien : avec le droit seulement', async () => {
    const trouver = async (a: Agent) => ((await a.get('/api/intervenants').expect(200)).body.data as Record<string, unknown>[]).find((t) => t.id === ids.technicien)!
    expect((await trouver(agents.dora)).coutHoraire).toBeGreaterThan(0)
    expect((await trouver(agents.mael)).coutHoraire).toBeGreaterThan(0)
    expect((await trouver(agents.anna)).coutHoraire).toBeUndefined()
    // Admin sans « coûts » : la fiche complète reste, sans taux, coefficient ni prix de vente
    const t = await trouver(agents.adam)
    expect(t.coutHoraire).toBeUndefined()
    expect(t.contrat).toMatchObject({ tauxBrut: null, coefCharge: null, prixVente: null })
  })

  it('sans le droit : une modification ne change pas le taux ni le coefficient', async () => {
    const r = await agents.adam.patch(`/api/intervenants/${ids.technicien}`).send({ telephone: '0600000000', tauxBrut: null, coefCharge: 2 }).expect(200)
    expect(r.body.data.telephone).toBe('0600000000')
    expect(r.body.data.contrat).toMatchObject({ tauxBrut: null, coefCharge: null })
    const enBase = await prisma.intervenant.findUniqueOrThrow({ where: { id: ids.technicien } })
    expect(Number(enBase.tauxBrut)).toBe(15)
    expect(Number(enBase.coefCharge)).toBe(1.8)
  })
})
