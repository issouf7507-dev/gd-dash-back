// Absences et congés des techniciens, sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let adci: ReturnType<typeof request.agent>
let technicien: ReturnType<typeof request.agent>
let interimaire: string
let alternant: string

async function connecter(email: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)
  return agent
}

beforeAll(async () => {
  await prisma.absenceTechnicien.deleteMany()
  await prisma.utilisateur.deleteMany()
  await prisma.intervenant.deleteMany({ where: { nom: { in: ['ABS INTERIM', 'ABS ALTERNANT'] } } })
  const passwordHash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Kassa', nom: 'ADCI', email: 'adci@test.local', role: Role.ADCI, passwordHash } })
  await prisma.utilisateur.create({ data: { prenom: 'Charg', nom: 'AFFAIRES', email: 'ca@test.local', role: Role.CHARGE_AFFAIRES, passwordHash } })
  interimaire = (await prisma.intervenant.create({ data: { nom: 'ABS INTERIM', specialites: [], contrat: 'Intérim' } })).id
  alternant = (await prisma.intervenant.create({ data: { nom: 'ABS ALTERNANT', specialites: [], poste: 'Apprenti' } })).id
  adci = await connecter('adci@test.local')
  technicien = await connecter('ca@test.local')
})
afterAll(() => prisma.$disconnect())

describe('absences des techniciens', () => {
  it('profil intérim / alternant visible sur la fiche', async () => {
    const liste = (await adci.get('/api/intervenants').expect(200)).body.data as { id: string; profil: string | null }[]
    expect(liste.find((t) => t.id === interimaire)?.profil).toBe('Intérim')
    expect(liste.find((t) => t.id === alternant)?.profil).toBe('Alternant')
  })

  it('saisie, chevauchement refusé, demi-journées, période, modification et suppression', async () => {
    const base = { intervenantId: alternant, motif: 'École (alternance)', debut: '2031-03-02', fin: '2031-03-06' }
    await technicien.post('/api/absences').send(base).expect(403)
    await adci.post('/api/absences').send({ ...base, fin: '2031-03-01' }).expect(400)
    await adci.post('/api/absences').send({ ...base, periode: 'Matin' }).expect(400)
    const ecole = (await adci.post('/api/absences').send(base).expect(201)).body.data
    expect(ecole).toMatchObject({ motif: 'École (alternance)', debut: '2031-03-02', fin: '2031-03-06', periode: 'Journée', creePar: 'Kassa ADCI' })
    // Chevauchement avec la même personne
    expect((await adci.post('/api/absences').send({ ...base, motif: 'Maladie', debut: '2031-03-06', fin: '2031-03-09' }).expect(409)).body.error.message).toContain('École')

    // Matin et après-midi le même jour : possible ; deux matins : refusé
    const jourInterim = { intervenantId: interimaire, motif: 'Autre', debut: '2031-03-10', fin: '2031-03-10' }
    await adci.post('/api/absences').send({ ...jourInterim, periode: 'Matin' }).expect(201)
    await adci.post('/api/absences').send({ ...jourInterim, periode: 'Matin' }).expect(409)
    await adci.post('/api/absences').send({ ...jourInterim, periode: 'Après-midi' }).expect(201)
    await adci.post('/api/absences').send({ ...jourInterim, periode: 'Journée' }).expect(409)

    // Lecture par période (tous les rôles connectés)
    const mars = (await technicien.get('/api/absences?du=2031-03-05&au=2031-03-10').expect(200)).body.data
    expect(mars).toHaveLength(3)
    expect((await adci.get('/api/absences?du=2031-03-07&au=2031-03-09').expect(200)).body.data).toHaveLength(0)
    expect((await adci.get(`/api/absences?intervenantId=${alternant}`).expect(200)).body.data).toHaveLength(1)

    // Modification : la même absence ne se chevauche pas elle-même
    const modifiee = (await adci.put(`/api/absences/${ecole.id}`).send({ ...base, fin: '2031-03-04', commentaire: 'Semaine écourtée' }).expect(200)).body.data
    expect(modifiee).toMatchObject({ fin: '2031-03-04', commentaire: 'Semaine écourtée' })
    await adci.delete(`/api/absences/${ecole.id}`).expect(200)
    await adci.delete(`/api/absences/${ecole.id}`).expect(404)
  })
})
