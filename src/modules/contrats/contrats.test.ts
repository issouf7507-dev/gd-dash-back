// Contrats d'entretien : import du fichier de l'ancien logiciel et rattachement au chantier, sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, Role, TypeClient } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { lireContrats } from './import.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let adci: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
const ids: Record<string, string> = {}

// 46023 = 2026-01-01, 46140 = 2026-04-28
const ENTETE = ['Etat', 'Code', 'Désignation', 'Démarrage', 'Client', "Chargé d'Affaires", 'Métier', 'Etablissement', 'Référence / Objet', 'Chantier', 'Créateur', 'Créé le']
const FICHIER = classeur([
  ENTETE,
  ['Accepté', 'CT-260004', '16 RUE DAVAL 75011 PARIS', 46023.04, 'CABINET IFNOR', 'Davis TOURE', 'ENTRETIEN', 'G.D. COUVERTURE', '', 'CHT26-2729', 'RKONE', 46140.08],
  ['Accepté', 'CT-260005', '', 46023.04, '', '', 'ENTRETIEN', 'G.D. COUVERTURE', '', 'CHT26-2729', '', 46140.08],
  ['Accepté', 'CT-260006', '4 VILLA DES OTAGES 75020 PARIS', 46023.04, 'CENTURY 21', '', 'ENTRETIEN', 'G.D. COUVERTURE', '', 'CHT26-2911', '', ''],
  ['Accepté', '', 'sans code', '', '', '', '', '', '', '', '', ''],
  ['Accepté', 'CT-260004', 'doublon', '', '', '', '', '', '', '', '', ''],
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
  ids.davis = (await u('Davis', 'TOURE', Role.CHARGE_AFFAIRES)).id
  await u('Hamady', '', Role.CONDUCTEUR)
  ids.ifnor = (await prisma.client.create({ data: { nom: 'Cabinet Ifnor', type: TypeClient.SYNDIC } })).id
  ids.chantier = (
    await prisma.chantier.create({ data: { numero: 'CHT26-2911', devisNumeros: [], adresse: 'x', clientId: ids.ifnor, categorie: Categorie.COUVERTURE, equipes: '' } })
  ).id
  adci = request.agent(app)
  await adci.post('/api/auth/login').send({ email: 'kassa@test.local', password: PASSWORD }).expect(200)
  conducteur = request.agent(app)
  await conducteur.post('/api/auth/login').send({ email: 'hamady@test.local', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await prisma.contrat.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

const envoyer = (agent: ReturnType<typeof request.agent>, chemin: string, fichier = FICHIER) =>
  agent.post(chemin).set('Content-Type', 'application/octet-stream').send(fichier)

describe('lecture du fichier', () => {
  it('lignes, dates, métier et lignes ignorées', () => {
    const { lignes, erreurs } = lireContrats(FICHIER)
    expect(lignes.map((l) => l.numero)).toEqual(['CT-260004', 'CT-260005', 'CT-260006'])
    expect(lignes[0]).toMatchObject({ etat: 'Accepté', adresse: '16 RUE DAVAL 75011 PARIS', client: 'CABINET IFNOR', metier: 'Entretien', chantierCode: 'CHT26-2729', createur: 'RKONE' })
    expect(lignes[0].dateDemarrage?.toISOString().slice(0, 10)).toBe('2026-01-01')
    expect(lignes[1]).toMatchObject({ adresse: null, client: null })
    expect(erreurs.map((e) => e.message)).toEqual(['Code de contrat vide : ligne ignorée', 'CT-260004 déjà présent ligne 2 : ligne ignorée'])
  })
})

describe('/api/contrats', () => {
  it('import refusé aux conducteurs', async () => {
    await envoyer(conducteur, '/api/contrats/import?simulation=1').expect(403)
  })

  it('simulation puis import : rattachés au chantier existant, aucun chantier créé', async () => {
    const sim = (await envoyer(adci, '/api/contrats/import?simulation=1').expect(200)).body.data
    expect(sim).toMatchObject({ simulation: true, total: 5, crees: 3, ignores: 2 })
    expect(await prisma.contrat.count()).toBe(0)

    await envoyer(adci, '/api/contrats/import').expect(200)
    expect(await prisma.chantier.count()).toBe(1)
    const liste = (await adci.get('/api/contrats').expect(200)).body.data as Record<string, unknown>[]
    const c = (n: string) => liste.find((x) => x.numero === n)!
    expect(c('CT-260004')).toMatchObject({ clientId: ids.ifnor, chargeAffairesId: ids.davis, chantierId: null, chantierCode: 'CHT26-2729', dateDemarrage: '2026-01-01' })
    expect(c('CT-260005')).toMatchObject({ clientId: null, adresse: null })
    expect(c('CT-260006')).toMatchObject({ chantierId: ids.chantier })
    // CENTURY 21 absent : créé
    expect(c('CT-260006').clientId).toBeTruthy()
  })

  it('réimport : rien n’est dupliqué ni effacé', async () => {
    await adci.patch(`/api/contrats/${(await prisma.contrat.findUniqueOrThrow({ where: { numero: 'CT-260005' } })).id}`).send({ adresse: '1 rue Saisie' }).expect(200)
    const r = (await envoyer(adci, '/api/contrats/import').expect(200)).body.data
    expect(r).toMatchObject({ crees: 0, misAJour: 0, inchanges: 3 })
    expect((await prisma.contrat.findUniqueOrThrow({ where: { numero: 'CT-260005' } })).adresse).toBe('1 rue Saisie')
  })

  it('créer le chantier cité : il reprend tous les contrats qui l’attendent', async () => {
    const davis = request.agent(app)
    await davis.post('/api/auth/login').send({ email: 'davis@test.local', password: PASSWORD }).expect(200)
    const ch = await davis
      .post('/api/chantiers')
      .send({ numero: 'CHT26-2729', adresse: 'Contrats 2026', clientId: ids.ifnor, categorie: 'Couverture', equipes: '', devisNumeros: [] })
      .expect(201)
    const rattaches = await prisma.contrat.findMany({ where: { chantierId: ch.body.data.id } })
    expect(rattaches.map((c) => c.numero).sort()).toEqual(['CT-260004', 'CT-260005'])
  })

  it('saisie, modification et suppression', async () => {
    const cree = (await adci.post('/api/contrats').send({ numero: 'CT-269999', adresse: '2 rue X', clientId: ids.ifnor }).expect(201)).body.data
    expect(cree).toMatchObject({ etat: 'Accepté', chantierId: null })
    await adci.post('/api/contrats').send({ numero: 'CT-269999' }).expect(409)
    await adci.post('/api/contrats/supprimer').send({ ids: [cree.id] }).expect(403)
    const direction = request.agent(app)
    await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'X', email: 'dir@test.local', role: Role.DIRECTION, passwordHash: await hashPassword(PASSWORD) } })
    await direction.post('/api/auth/login').send({ email: 'dir@test.local', password: PASSWORD }).expect(200)
    expect((await direction.post('/api/contrats/supprimer').send({ ids: [cree.id] }).expect(200)).body.data.count).toBe(1)
  })
  it('passages prévus, montant, durée, devis lié et dernier passage', async () => {
    const devis = await prisma.devis.create({ data: { numero: 'DGD26-0001', clientId: ids.ifnor, adresse: 'Paris', descriptif: '', commentaires: '', categorie: Categorie.COUVERTURE } })
    const c = (
      await adci
        .post('/api/contrats')
        .send({
          numero: 'CT-268888',
          dateDemarrage: '2026-01-01',
          dureeMois: 12,
          nombrePassages: 2,
          devisId: devis.id,
          passages: [
            { datePrevue: '2026-03-01', montantHT: 450 },
            { datePrevue: '2026-09-01', montantHT: 450.5 },
          ],
        })
        .expect(201)
    ).body.data
    expect(c).toMatchObject({
      dureeMois: 12,
      nombrePassages: 2,
      devisId: devis.id,
      montantHT: 900.5,
      dernierPassage: null,
      passages: [
        { datePrevue: '2026-03-01', montantHT: 450 },
        { datePrevue: '2026-09-01', montantHT: 450.5 },
      ],
    })

    // Modifier sans envoyer les passages ne les touche pas ; les envoyer les remplace
    expect((await adci.patch(`/api/contrats/${c.id}`).send({ dateDernierPassage: '2026-03-02' }).expect(200)).body.data).toMatchObject({
      dernierPassage: '2026-03-02',
      montantHT: 900.5,
    })
    const remplace = (await adci.patch(`/api/contrats/${c.id}`).send({ nombrePassages: 1, passages: [{ datePrevue: null, montantHT: null }] }).expect(200)).body.data
    expect(remplace).toMatchObject({ passages: [{ datePrevue: null, montantHT: null }], montantHT: null })
    await adci.patch(`/api/contrats/${c.id}`).send({ passages: [{ datePrevue: '2026-01-01', montantHT: -1 }] }).expect(400)

    // Dernière intervention passée du contrat, plus récente que la date saisie : c'est elle qui compte
    await prisma.intervention.create({
      data: { numero: 'INT-CT-1', categorie: Categorie.COUVERTURE, clientId: ids.ifnor, adresse: 'x', descriptif: '', commentaires: '', contratId: c.id, datePassage: new Date('2026-06-15') },
    })
    await prisma.intervention.create({
      data: { numero: 'INT-CT-2', categorie: Categorie.COUVERTURE, clientId: ids.ifnor, adresse: 'x', descriptif: '', commentaires: '', contratId: c.id, datePassage: new Date('2099-01-01') },
    })
    const liste = (await adci.get('/api/contrats').expect(200)).body.data as { id: string; dernierPassage: string }[]
    expect(liste.find((x) => x.id === c.id)?.dernierPassage).toBe('2026-06-15')

    // Devis supprimé : le contrat reste, sans devis
    await prisma.devis.delete({ where: { id: devis.id } })
    expect((await adci.get('/api/contrats').expect(200)).body.data.find((x: { id: string }) => x.id === c.id).devisId).toBeNull()
    await prisma.intervention.deleteMany({ where: { contratId: c.id } })
  })

  it('rattaché à un chantier : le contrat reprend son adresse (sauf adresse saisie)', async () => {
    const base = { devisNumeros: [], clientId: ids.ifnor, categorie: Categorie.COUVERTURE, equipes: '' }
    const a = await prisma.chantier.create({ data: { ...base, numero: 'CHT26-8801', adresse: '73 boulevard de Clichy', codePostal: '75009', ville: 'PARIS' } })
    const b = await prisma.chantier.create({ data: { ...base, numero: 'CHT26-8802', adresse: '16 rue Daval', codePostal: '75011', ville: 'PARIS' } })
    const c = (await adci.post('/api/contrats').send({ numero: 'CT-268801', chantierId: a.id }).expect(201)).body.data
    expect(c.adresse).toBe('73 boulevard de Clichy, 75009 PARIS')
    // Rattaché à un autre chantier : son adresse
    const m = (await adci.patch(`/api/contrats/${c.id}`).send({ chantierId: b.id }).expect(200)).body.data
    expect(m.adresse).toBe('16 rue Daval, 75011 PARIS')
    // Adresse saisie : gardée
    const s = (await adci.post('/api/contrats').send({ numero: 'CT-268802', chantierId: a.id, adresse: 'Bât. B, 73 bd de Clichy' }).expect(201)).body.data
    expect(s.adresse).toBe('Bât. B, 73 bd de Clichy')
    await prisma.contrat.deleteMany({ where: { id: { in: [c.id, s.id] } } })
    await prisma.chantier.deleteMany({ where: { id: { in: [a.id, b.id] } } })
  })

  it('crée une intervention par passage prévu, sans doublon, et lui reporte la date tant qu’elle n’est pas affectée', async () => {
    const yy = String(new Date().getFullYear()).slice(2)
    const passages = [
      { datePrevue: '2027-03-01', montantHT: 100 },
      { datePrevue: '2027-06-01', montantHT: 100 },
      { datePrevue: null, montantHT: 100.5 },
    ]
    const r = await adci.post('/api/contrats').send({ numero: 'CT-279001', adresse: '5 rue Entretien', clientId: ids.ifnor, metier: 'Plomberie', passages }).expect(201)
    expect(r.body.data.interventions).toMatchObject({ creees: 3, sansClient: false })
    const liste = () => prisma.intervention.findMany({ where: { contratId: r.body.data.id }, orderBy: { passageContrat: 'asc' } })
    let l = await liste()
    expect(l.map((i) => i.passageContrat)).toEqual([1, 2, 3])
    expect(l[0]).toMatchObject({ adresse: '5 rue Entretien', clientId: ids.ifnor, categorie: Categorie.PLOMBERIE, planification: 'EN_ATTENTE', validation: 'VALIDEE', origine: 'CONTRAT' })
    expect(l[0].numero).toMatch(new RegExp(`^INT${yy}-\\d{4}$`))
    expect(new Set(l.map((i) => i.numero)).size).toBe(3)
    expect(l[2]).toMatchObject({ datePassage: null, planification: 'A_PLANIFIER' })
    expect(l[2].descriptif).toContain('Passage 3/3 du contrat d’entretien CT-279001')

    // Passage 1 affecté à un technicien : sa date ne bouge plus ; passage 2 redaté : l'intervention suit ; un 4e passage : une intervention de plus
    const tech = await prisma.intervenant.create({ data: { nom: 'Tech Contrat', specialites: [] } })
    await prisma.intervention.update({ where: { id: l[0].id }, data: { technicienId: tech.id } })
    const p2 = [{ ...passages[0], datePrevue: '2027-03-15' }, { ...passages[1], datePrevue: '2027-06-20' }, passages[2], { datePrevue: '2027-12-01', montantHT: 100 }]
    const m = await adci.patch(`/api/contrats/${r.body.data.id}`).send({ passages: p2 }).expect(200)
    expect(m.body.data.interventions).toMatchObject({ creees: 1, misesAJour: 1 })
    l = await liste()
    expect(l).toHaveLength(4)
    expect(l[0].datePassage?.toISOString().slice(0, 10)).toBe('2027-03-01')
    expect(l[1].datePassage?.toISOString().slice(0, 10)).toBe('2027-06-20')

    // Sans client : rien n'est créé, et on le dit
    const s = await adci.post('/api/contrats').send({ numero: 'CT-279002', passages: [{ datePrevue: '2027-01-10', montantHT: null }] }).expect(201)
    expect(s.body.data.interventions).toMatchObject({ creees: 0, sansClient: true })
    await prisma.intervention.deleteMany({ where: { contratId: { in: [r.body.data.id, s.body.data.id] } } })
    await prisma.intervenant.delete({ where: { id: tech.id } })
    await prisma.contrat.deleteMany({ where: { id: { in: [r.body.data.id, s.body.data.id] } } })
  })
})
