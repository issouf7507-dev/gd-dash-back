import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Role } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
type Agent = ReturnType<typeof request.agent>
const agents = {} as Record<'admin' | 'adci' | 'sansPrix', Agent>
const EMAILS = ['ph-admin@test.local', 'ph-adci@test.local', 'ph-sansprix@test.local']

const nettoyer = async () => {
  await prisma.phaseModele.deleteMany()
  await prisma.ouvrage.deleteMany({ where: { code: { startsWith: 'PHT-' } } })
  await prisma.auditLog.deleteMany({ where: { user: { email: { in: EMAILS } } } })
  await prisma.utilisateur.deleteMany({ where: { email: { in: EMAILS } } })
}
beforeAll(async () => {
  await nettoyer()
  const base = { prenom: 'Test', nom: 'PHASES', passwordHash: await hashPassword(PASSWORD) }
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[0], role: Role.ADMIN } })
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[1], role: Role.ADCI } })
  await prisma.utilisateur.create({ data: { ...base, email: EMAILS[2], role: Role.ADCI, fonctions: ['assistant'] } })
  for (const [i, nom] of (['admin', 'adci', 'sansPrix'] as const).entries()) {
    agents[nom] = request.agent(app)
    await agents[nom].post('/api/auth/login').send({ email: EMAILS[i], password: PASSWORD }).expect(200)
  }
  await prisma.ouvrage.create({ data: { code: 'PHT-1', designation: 'Dépose', descriptif: 'Dépose soignée', unite: 'M2', debourseSec: 50, heures: 0.5 } })
})
afterAll(nettoyer)

const ENTETE = ['Code phase', 'Désignation phase', 'Famille', 'Lignes sans texte', 'Niveau', 'Type', 'Référence', 'Quantité', 'Texte']
const FICHIER = [
  ENTETE,
  ['P1', 'Réfection', 'Zinc', '', 1, 'O', 'pht-1', 4, ''],
  ['P1', 'Réfection', 'Zinc', '', 1, 'P', '', '', 'Nettoyage'],
  ['P1', 'Réfection', 'Zinc', '', 2, 'O', 'PHT-INCONNU', 1, ''],
  ['P2', 'À compléter', '', 3, '', '', '', '', ''],
]
const importer = async (f: (string | number)[][], simulation = false) =>
  (await agents.admin.post(`/api/reprise/phases${simulation ? '?simulation=1' : ''}`).set('Content-Type', 'application/octet-stream').send(classeur(f)).expect(200)).body.data
const liste = async () => (await agents.adci.get('/api/phases').expect(200)).body.data

describe('phases enregistrées', () => {
  it('reprend les phases de l’ADCI, sans doublon', async () => {
    expect((await agents.admin.post('/api/reprise/detecter').set('Content-Type', 'application/octet-stream').send(classeur(FICHIER)).expect(200)).body.data.type).toBe('phases')
    expect(await importer(FICHIER, true)).toMatchObject({ simulation: true, crees: 2 })
    expect(await liste()).toEqual([])
    const r = await importer(FICHIER)
    expect(r).toMatchObject({ total: 2, crees: 2, misAJour: 0 })
    expect(r.notes[0]).toContain('PHT-INCONNU')
    expect(await importer(FICHIER)).toMatchObject({ crees: 0, misAJour: 0, inchanges: 2 })
    expect(await importer([ENTETE, ['P1', 'Réfection zinc', 'Zinc', '', 1, 'O', 'PHT-1', 4, '']])).toMatchObject({ misAJour: 1 })
    await importer(FICHIER)
    expect(await liste()).toMatchObject([
      { code: 'P1', designation: 'Réfection', famille: 'Zinc', nbLignes: 2, debourse: 200, sansTexte: 0 },
      { code: 'P2', nbLignes: 0, sansTexte: 3 },
    ])
  })

  it('donne la phase prête à ajouter, avec les textes et déboursés de la bibliothèque', async () => {
    const [p1] = await liste()
    const lignes = (await agents.adci.get(`/api/phases/${p1.id}/lignes`).expect(200)).body.data
    expect(lignes.map((l: Record<string, unknown>) => [l.type, l.niveau, l.descriptif, l.quantite, l.debourse])).toEqual([
      ['titre', 1, 'Réfection', 0, 0],
      ['ligne', 2, 'Dépose soignée', 4, 50],
      ['sousTitre', 2, 'Nettoyage', 0, 0],
      ['ligne', 3, 'Ouvrage PHT-INCONNU absent de la bibliothèque', 1, 0],
    ])
    expect(lignes[1]).toMatchObject({ unite: 'M2', heures: 0.5, tauxTVA: 10, prixForce: null })
  })

  it('garde une phase d’un devis, et la supprime (Direction ou Admin)', async () => {
    const l = { type: 'ligne', niveau: 1, reference: null, descriptif: 'Article libre', unite: 'U', quantite: 2, prixForce: 30, tauxTVA: null }
    expect((await agents.adci.post('/api/phases').send({ designation: 'Ma phase', famille: null, lignes: [l] }).expect(201)).body.data.code).toBe('GKF0001')
    const p = (await liste()).find((x: { code: string }) => x.code === 'GKF0001')
    expect((await agents.adci.get(`/api/phases/${p.id}/lignes`).expect(200)).body.data[1]).toMatchObject({ niveau: 2, descriptif: 'Article libre', prixForce: 30, quantite: 2 })
    await agents.adci.delete(`/api/phases/${p.id}`).expect(403)
    await agents.admin.delete(`/api/phases/${p.id}`).expect(200)
    expect(await liste()).toHaveLength(2)
  })

  it('est réservée à qui voit les prix ; la reprise, à la Direction et à l’Admin', async () => {
    await agents.sansPrix.get('/api/phases').expect(403)
    await agents.adci.post('/api/reprise/phases').set('Content-Type', 'application/octet-stream').send(classeur(FICHIER)).expect(403)
  })

  it('reprend la liste de la bibliothèque au forfait, sans écraser une phase détaillée', async () => {
    const entete = ['', 'Code', 'Descriptif Commercial', 'Famille', 'Prix Déboursé', 'Prix Vente', 'Mots cles']
    const fichier = (prix: string) => [entete, ['', 'L1', 'REFECTION DE BANQUETTE EN ZINC/', 'COUVERTURE ZINC', '184.840', prix, ''], ['', 'P1', 'AUTRE TEXTE/', 'Zinc', '10', '20', '']]
    expect((await agents.admin.post('/api/reprise/detecter').set('Content-Type', 'application/octet-stream').send(classeur(fichier('403.860'))).expect(200)).body.data.type).toBe('phases')
    const r = await importer(fichier('403.860'))
    expect(r).toMatchObject({ crees: 1, misAJour: 0, inchanges: 1 })
    expect(r.notes.join(' ')).toContain('1 phase(s) déjà reprises avec leur détail')
    const phases: { id: string; code: string; designation: string; famille: string | null }[] = await liste()
    expect(phases.find((p) => p.code === 'P1')?.designation).toBe('Réfection')
    const l1 = phases.find((p) => p.code === 'L1')!
    expect(l1).toMatchObject({ designation: 'REFECTION DE BANQUETTE EN ZINC', famille: 'COUVERTURE ZINC' })
    const lignes = (await agents.adci.get(`/api/phases/${l1.id}/lignes`).expect(200)).body.data
    expect(lignes).toMatchObject([
      { type: 'titre', descriptif: 'REFECTION DE BANQUETTE EN ZINC' },
      { type: 'ligne', reference: null, descriptif: 'REFECTION DE BANQUETTE EN ZINC', quantite: 1, prixForce: 403.86, debourse: 184.84 },
    ])
    expect(await importer(fichier('410'))).toMatchObject({ crees: 0, misAJour: 1 })
  })
})
