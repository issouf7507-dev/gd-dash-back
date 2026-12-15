// Pointages (E10) : semaine par semaine, validation par le conducteur de ses chantiers ou la direction (tracée),
// dévalidation par la direction avec motif (tracée), heures validées × coût horaire dans le réel du chantier,
// heures non validées hors réel. Base gd_test ; le test nettoie ses propres données.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { debourseReelAvecPointage, joursSemaine, lundiDe, reelDesLignes } from '@gd/shared/pointages'
import { createApp } from '../../app.ts'
import { NatureHeure, Role, TypeIntervenant } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const LUNDI = '2026-11-02'
const agents: Record<'direction' | 'conducteur' | 'autreConducteur' | 'sansMarges', ReturnType<typeof request.agent>> = {} as never
const ids = { client: '', chantierA: '', chantierB: '', conducteur: '', t1: '', t2: '', interim: '', st: '', ligneB: '', ligneA1: '' }

const nettoyer = async () => {
  await prisma.validationPointage.deleteMany({ where: { auteur: { email: { endsWith: '@pointage.test' } } } })
  await prisma.heureTechnicien.deleteMany({ where: { intervenant: { nom: { startsWith: 'PTG ' } } } })
  await prisma.intervenant.deleteMany({ where: { nom: { startsWith: 'PTG ' } } })
  await prisma.chantier.deleteMany({ where: { numero: { startsWith: 'CHT-PTG' } } })
  await prisma.client.deleteMany({ where: { nom: 'CLIENT POINTAGE' } })
  await prisma.reglage.deleteMany({ where: { cle: 'pointage.coutHoraireDefaut' } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@pointage.test' } } })
}

const connecter = async (email: string) => {
  const a = request.agent(app)
  await a.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)
  return a
}

beforeAll(async () => {
  await nettoyer()
  const passwordHash = await hashPassword(PASSWORD)
  const user = (prenom: string, email: string, role: Role, droits?: object) =>
    prisma.utilisateur.create({ data: { prenom, nom: 'Pointage', email, role, passwordHash, ...(droits && { droits }) } })
  await user('Dir', 'dir@pointage.test', Role.DIRECTION)
  ids.conducteur = (await user('Cond', 'cond@pointage.test', Role.CONDUCTEUR)).id
  await user('Autre', 'autre@pointage.test', Role.CONDUCTEUR)
  await user('Sans', 'sans@pointage.test', Role.CONDUCTEUR, { accordes: [], retires: ['marges'] })
  ids.client = (await prisma.client.create({ data: { nom: 'CLIENT POINTAGE' } })).id
  const chantier = (numero: string, conducteurId: string | null) =>
    prisma.chantier.create({ data: { numero, devisNumeros: [], adresse: '1 rue du Test', clientId: ids.client, categorie: 'COUVERTURE', equipes: '', conducteurId, debourseReel: 1000 } })
  ids.chantierA = (await chantier('CHT-PTG1', ids.conducteur)).id
  ids.chantierB = (await chantier('CHT-PTG2', null)).id
  const tech = (nom: string, data: object = {}) => prisma.intervenant.create({ data: { nom, specialites: [], ...data } })
  // 20 € brut × 1,5 de charges = 30 €/h
  ids.t1 = (await tech('PTG Salarié chiffré', { tauxBrut: 20, coefCharge: 1.5, heuresHebdo: 35 })).id
  ids.t2 = (await tech('PTG Salarié sans taux')).id
  ids.interim = (await tech('PTG Intérimaire', { poste: 'Intérimaire' })).id
  ids.st = (await tech('PTG Sous-traitant', { type: TypeIntervenant.SOUS_TRAITANT })).id
  const heure = (intervenantId: string, date: string, heures: number, chantierId: string, nature: NatureHeure = NatureHeure.PRODUCTIVE) =>
    prisma.heureTechnicien.create({ data: { intervenantId, date: new Date(`${date}T00:00:00Z`), heures, nature, chantierId } })
  ids.ligneA1 = (await heure(ids.t1, '2026-11-02', 8, ids.chantierA)).id
  await heure(ids.t2, '2026-11-03', 7, ids.chantierA)
  await heure(ids.interim, '2026-11-04', 6, ids.chantierA)
  await heure(ids.st, '2026-11-05', 5, ids.chantierA)
  await heure(ids.t1, '2026-11-06', 2, ids.chantierA, NatureHeure.ABSENCE)
  ids.ligneB = (await heure(ids.t1, '2026-11-04', 3, ids.chantierB)).id
  // Semaine suivante : jamais validée, ne doit pas entrer dans le réel
  await heure(ids.t1, '2026-11-09', 4, ids.chantierA)
  agents.direction = await connecter('dir@pointage.test')
  agents.conducteur = await connecter('cond@pointage.test')
  agents.autreConducteur = await connecter('autre@pointage.test')
  agents.sansMarges = await connecter('sans@pointage.test')
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

const reelA = async (agent = agents.direction) => {
  const r = await agent.get(`/api/pointages/reel?chantierId=${ids.chantierA}`).expect(200)
  return r.body.data[0]
}

describe('Règles communes', () => {
  it('ramène une date au lundi de sa semaine', () => {
    expect(lundiDe('2026-11-05')).toBe('2026-11-02')
    expect(lundiDe('2026-11-08')).toBe('2026-11-02')
    expect(lundiDe('2026-11-02')).toBe('2026-11-02')
    expect(joursSemaine('2026-11-02')).toHaveLength(7)
  })

  it('le réel ne compte que le temps passé et ne valorise pas les sous-traitants', () => {
    const r = reelDesLignes('c', [
      { date: '2026-11-02', heures: 8, nature: 'Productive', categorie: 'MO', coutHoraire: 30 },
      { date: '2026-11-03', heures: 2, nature: 'Absence', categorie: 'MO', coutHoraire: 30 },
      { date: '2026-11-03', heures: 5, nature: 'Productive', categorie: 'Sous-traitant', coutHoraire: 30 },
      { date: '2026-12-01', heures: 1, nature: 'Non productive', categorie: 'Intérim', coutHoraire: 20 },
    ])
    expect(r).toMatchObject({ heuresMO: 8, heuresINT: 1, heuresST: 5, mainOeuvre: 240, interimaires: 20 })
    expect(Object.keys(r.parMois)).toEqual(['2026-11', '2026-12'])
    expect(debourseReelAvecPointage(1000, r)).toBe(1260)
    expect(debourseReelAvecPointage(null, { ...r, mainOeuvre: null })).toBeNull()
  })
})

describe('Pointages (API)', () => {
  it('règle le coût horaire par défaut (direction seulement)', async () => {
    await agents.conducteur.patch('/api/pointages/reglages').send({ 'pointage.coutHoraireDefaut': 25 }).expect(403)
    const r = await agents.direction.patch('/api/pointages/reglages').send({ 'pointage.coutHoraireDefaut': 25 }).expect(200)
    expect(r.body.data['pointage.coutHoraireDefaut']).toBe(25)
    // Sans l'habilitation « coûts », la valeur n'est pas transmise
    expect((await agents.conducteur.get('/api/pointages/reglages').expect(200)).body.data['pointage.coutHoraireDefaut']).toBeNull()
  })

  it('montre la semaine, coûts horaires selon l’habilitation « coûts »', async () => {
    const d = (await agents.direction.get('/api/pointages/semaine?lundi=2026-11-05').expect(200)).body.data
    expect(d.lundi).toBe(LUNDI)
    expect(d.dimanche).toBe('2026-11-08')
    const miennes = d.lignes.filter((l: { intervenantNom: string }) => l.intervenantNom.startsWith('PTG '))
    expect(miennes).toHaveLength(6)
    const t1 = miennes.find((l: { id: string }) => l.id === ids.ligneA1)
    expect(t1).toMatchObject({ coutHoraire: 30, coutParDefaut: false, categorie: 'MO', chantierNumero: 'CHT-PTG1', validee: false })
    expect(miennes.find((l: { intervenantId: string }) => l.intervenantId === ids.t2)).toMatchObject({ coutHoraire: 25, coutParDefaut: true })
    expect(miennes.find((l: { intervenantId: string }) => l.intervenantId === ids.interim).categorie).toBe('Intérim')
    expect(d.peutDevalider).toBe(true)
    const c = (await agents.conducteur.get(`/api/pointages/semaine?lundi=${LUNDI}`).expect(200)).body.data
    const vueCond = c.lignes.find((l: { id: string }) => l.id === ids.ligneA1)
    expect(vueCond.coutHoraire).toBeNull()
    expect(vueCond.peutValider).toBe(true)
    expect(c.lignes.find((l: { id: string }) => l.id === ids.ligneB).peutValider).toBe(false)
    expect(c.peutDevalider).toBe(false)
  })

  it('heures non validées : hors réel', async () => {
    const r = await reelA()
    expect(r).toMatchObject({ heuresMO: 0, heuresINT: 0, mainOeuvre: 0, heuresNonValidees: 30 })
  })

  it('un conducteur ne valide pas les chantiers des autres', async () => {
    await agents.autreConducteur.post('/api/pointages/semaine/validation').send({ lundi: LUNDI }).expect(400)
    await agents.direction.get('/api/pointages/semaine').expect(200)
  })

  it('le conducteur valide la semaine de son chantier : tracé, verrouillé, porté au réel', async () => {
    const d = (await agents.conducteur.post('/api/pointages/semaine/validation').send({ lundi: '2026-11-04' }).expect(200)).body.data
    const a = d.lignes.find((l: { id: string }) => l.id === ids.ligneA1)
    expect(a).toMatchObject({ validee: true, validePar: 'Cond Pointage' })
    expect(a.valideLe).toBeTruthy()
    // Chantier B (sans conducteur) : hors de sa charge, laissé de côté
    expect(d.lignes.find((l: { id: string }) => l.id === ids.ligneB).validee).toBe(false)
    expect(d.journal[0]).toMatchObject({ action: 'Validation', auteur: 'Cond Pointage', nbLignes: 5, heures: 28 })
    // Ligne validée : plus modifiable
    await agents.conducteur.patch(`/api/intervenants/heures/${ids.ligneA1}`).send({ heures: 9 }).expect(409)

    // Réel : 8 h × 30 + 7 h × 25 (coût par défaut) en MO, 6 h × 25 en intérim ; sous-traitant compté, non valorisé ;
    // absence hors réel ; semaine suivante (4 h non validées) hors réel
    const r = await reelA()
    expect(r).toMatchObject({ heuresMO: 15, heuresINT: 6, heuresST: 5, mainOeuvre: 415, interimaires: 150, heuresNonValidees: 4 })
    expect(r.parMois['2026-11']).toMatchObject({ heuresMO: 15, mainOeuvre: 415 })
    // Sans l'habilitation « marges » : heures visibles, montants masqués
    expect(await reelA(agents.sansMarges)).toMatchObject({ heuresMO: 15, mainOeuvre: null, interimaires: null })
  })

  it('le coût retenu à la validation ne bouge plus quand le réglage change', async () => {
    await agents.direction.patch('/api/pointages/reglages').send({ 'pointage.coutHoraireDefaut': 40 }).expect(200)
    expect((await reelA()).mainOeuvre).toBe(415)
  })

  it('dévalidation : direction seule, motif obligatoire, tracée ; les heures sortent du réel', async () => {
    await agents.conducteur.post('/api/pointages/semaine/devalidation').send({ lundi: LUNDI, chantierId: ids.chantierA, motif: 'Erreur de saisie' }).expect(403)
    await agents.direction.post('/api/pointages/semaine/devalidation').send({ lundi: LUNDI, chantierId: ids.chantierA }).expect(400)
    const d = (await agents.direction.post('/api/pointages/semaine/devalidation').send({ lundi: LUNDI, chantierId: ids.chantierA, motif: 'Erreur de saisie' }).expect(200)).body
      .data
    expect(d.journal[0]).toMatchObject({ action: 'Dévalidation', auteur: 'Dir Pointage', motif: 'Erreur de saisie', chantierNumero: 'CHT-PTG1', nbLignes: 5 })
    expect(d.journal).toHaveLength(2)
    expect(d.lignes.find((l: { id: string }) => l.id === ids.ligneA1)).toMatchObject({ validee: false, validePar: null })
    expect(await reelA()).toMatchObject({ heuresMO: 0, mainOeuvre: 0, heuresNonValidees: 30 })
    // De nouveau modifiable
    await agents.conducteur.patch(`/api/intervenants/heures/${ids.ligneA1}`).send({ heures: 9 }).expect(200)
  })

  it('la direction valide ligne par ligne, tout chantier', async () => {
    const d = (await agents.direction.post('/api/pointages/semaine/validation').send({ lundi: LUNDI, ids: [ids.ligneB] }).expect(200)).body.data
    expect(d.lignes.find((l: { id: string }) => l.id === ids.ligneB)).toMatchObject({ validee: true, validePar: 'Dir Pointage' })
    expect(d.lignes.find((l: { id: string }) => l.id === ids.ligneA1).validee).toBe(false)
    const r = (await agents.direction.get(`/api/pointages/reel?chantierId=${ids.chantierB}`).expect(200)).body.data[0]
    expect(r).toMatchObject({ heuresMO: 3, mainOeuvre: 90 })
  })
})
