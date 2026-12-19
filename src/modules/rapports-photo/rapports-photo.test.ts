// Rapports photo composés au bureau : préremplissage depuis l'intervention (sans OS inventé), brouillon et reprise,
// photos reclassées avec leur texte, aucun devis ni facture créé, droits, paramètres de la société (base gd_test).
import { access, readdir } from 'node:fs/promises'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// Dossier des photos propre aux tests, fixé avant le chargement de la configuration
vi.hoisted(() => {
  process.env.RAPPORTS_PHOTO_STOCKAGE = `${process.env.TMPDIR ?? '/tmp'}/gd-test-rapports-photo`
})

import { paginer, SOCIETE_RAPPORT_DEFAUT, REGLAGE_SOCIETE_RAPPORT } from '@gd/shared/rapports-photo'
import { createApp } from '../../app.ts'
import { BoiteDemande, Categorie, Role, TypeClient, TypeIntervention } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { ordreServiceDe } from './routes.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let direction: ReturnType<typeof request.agent>
let adv: ReturnType<typeof request.agent>
let ca: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
let caId = ''
let clientId = ''
let interSansOs = ''
let interAvecOs = ''
let reglageAvant: unknown = undefined

// Plus petite image PNG valide (1 × 1)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const nettoyer = async () => {
  await prisma.rapportPhoto.deleteMany({ where: { intervention: { numero: { startsWith: 'INT-RPH' } } } })
  await prisma.demandeMail.deleteMany({ where: { messageId: { startsWith: '<rph-' } } })
  await prisma.intervention.deleteMany({ where: { numero: { startsWith: 'INT-RPH' } } })
  await prisma.client.deleteMany({ where: { nom: 'CLIENT RAPPORT PHOTO' } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@rapports-photo.test' } } })
}

const connecter = async (email: string) => {
  const a = request.agent(app)
  await a.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200)
  return a
}

beforeAll(async () => {
  await nettoyer()
  reglageAvant = (await prisma.reglage.findUnique({ where: { cle: REGLAGE_SOCIETE_RAPPORT } }))?.valeur
  const hash = await hashPassword(PASSWORD)
  const u = (email: string, role: Role, prenom: string) => prisma.utilisateur.create({ data: { prenom, nom: 'Photo', email, role, passwordHash: hash } })
  await u('dir@rapports-photo.test', Role.DIRECTION, 'Dir')
  await u('adv@rapports-photo.test', Role.ADCI, 'Adv')
  caId = (await u('ca@rapports-photo.test', Role.CHARGE_AFFAIRES, 'Camille')).id
  await u('cdt@rapports-photo.test', Role.CONDUCTEUR, 'Cdt')
  clientId = (await prisma.client.create({ data: { nom: 'CLIENT RAPPORT PHOTO', type: TypeClient.SYNDIC, chargeAffairesId: caId } })).id
  const inter = (numero: string, type: TypeIntervention) =>
    prisma.intervention.create({
      data: {
        numero,
        categorie: Categorie.COUVERTURE,
        clientId,
        adresse: '12 rue Exemple',
        codePostal: '75012',
        ville: 'Paris',
        descriptif: 'Entretien du chéneau en zinc\nDébordement signalé côté rue, contrôler l’écoulement.',
        commentaires: 'Note interne : client mauvais payeur',
        budgetAlloue: 1234.56,
        datePassage: new Date('2026-12-15T00:00:00Z'),
        typeIntervention: type,
      },
    })
  interSansOs = (await inter('INT-RPH-01', TypeIntervention.DEPANNAGE)).id
  interAvecOs = (await inter('INT-RPH-02', TypeIntervention.ENTRETIEN)).id
  // Mails rattachés : le premier ramène un mot sans chiffre (inexploitable), le second un vrai n° d'OS
  for (const [n, reference] of [
    [1, 'pour'],
    [2, 'OS-EX-047'],
  ] as const) {
    await prisma.demandeMail.create({
      data: {
        messageId: `<rph-${n}@test>`,
        recuLe: new Date(Date.UTC(2026, 11, n)),
        expediteur: 'syndic@exemple.fr',
        objet: 'Demande',
        corps: '',
        donnees: { champs: { reference } },
        anomalies: [],
        pieces: [],
        boite: BoiteDemande.INTERVENTION,
        interventionId: interAvecOs,
      },
    })
  }
  direction = await connecter('dir@rapports-photo.test')
  adv = await connecter('adv@rapports-photo.test')
  ca = await connecter('ca@rapports-photo.test')
  conducteur = await connecter('cdt@rapports-photo.test')
})

afterAll(async () => {
  await nettoyer()
  if (reglageAvant === undefined) await prisma.reglage.deleteMany({ where: { cle: REGLAGE_SOCIETE_RAPPORT } })
  else await prisma.reglage.update({ where: { cle: REGLAGE_SOCIETE_RAPPORT }, data: { valeur: reglageAvant as object } })
  await prisma.$disconnect()
})

describe('Mise en page', () => {
  it('ne coupe jamais une rangée de photos et respecte le nombre de rangées par page', () => {
    const blocs = [
      { cle: 'entete', hauteur: 40 },
      { cle: 'contexte', hauteur: 20 },
      ...Array.from({ length: 5 }, (_, i) => ({ cle: `r${i}`, hauteur: 75, rangee: true })),
      { cle: 'conclusion', hauteur: 25 },
    ]
    // 2 rangées par page : 40 + 20 + 75 + 75 = 210 ≤ 219
    const pages = paginer(blocs, 219, 2)
    expect(pages[0]).toEqual(['entete', 'contexte', 'r0', 'r1'])
    expect(pages[1]).toEqual(['r2', 'r3'])
    expect(pages[2]).toEqual(['r4', 'conclusion'])
    // 1 rangée par page
    expect(paginer(blocs, 219, 1).map((p) => p.filter((c) => c.startsWith('r')).length)).toEqual([1, 1, 1, 1, 1])
    // Une rangée qui ne tient plus est reportée entière sur la page suivante
    expect(paginer([{ cle: 'a', hauteur: 200 }, { cle: 'r', hauteur: 30, rangee: true }], 219, 2)).toEqual([['a'], ['r']])
    // Un bloc plus haut que la page est posé seul
    expect(paginer([{ cle: 'long', hauteur: 400 }], 219, 2)).toEqual([['long']])
    expect(paginer([], 219, 2)).toEqual([[]])
  })

  it('ne reprend un ordre de service que s’il est exploitable : jamais inventé', () => {
    expect(ordreServiceDe([])).toBeNull()
    expect(ordreServiceDe([{ donnees: {} }, { donnees: { champs: { reference: 'pour' } } }])).toBeNull()
    expect(ordreServiceDe([{ donnees: { champs: { reference: 'pour' } } }, { donnees: { champs: { reference: 'OSMIL100000001' } } }])).toBe('OSMIL100000001')
  })
})

describe('Rapports photo', () => {
  let rapportId = ''

  it('retrouve l’intervention par son n° et affiche le site', async () => {
    const r = await adv.get('/api/rapports-photo/dossiers?q=INT-RPH').expect(200)
    expect(r.body.data).toHaveLength(2)
    expect(r.body.data[0]).toMatchObject({ clientNom: 'CLIENT RAPPORT PHOTO', site: '12 rue Exemple, 75012 Paris' })
  })

  it('crée un brouillon prérempli depuis une intervention sans devis ni OS, sans créer de devis ni de facture', async () => {
    const avant = { devis: await prisma.devis.count(), factures: await prisma.facture.count(), inter: await prisma.intervention.findUniqueOrThrow({ where: { id: interSansOs } }) }
    const r = await adv.post('/api/rapports-photo').send({ interventionId: interSansOs }).expect(201)
    rapportId = r.body.data.id
    expect(r.body.data).toMatchObject({
      statut: 'Brouillon',
      interventionNumero: 'INT-RPH-01',
      devisNumero: null,
      ordreService: null,
      clientNom: 'CLIENT RAPPORT PHOTO',
      site: '12 rue Exemple, 75012 Paris',
      datePassage: '2026-12-15',
      objet: 'Entretien du chéneau en zinc',
      modele: 'Avant / Après',
      rangeesParPage: 2,
      suiviParId: caId,
      suiviNom: 'Camille Photo',
      suiviFonction: "Chargé d'affaires",
      suiviEmail: 'ca@rapports-photo.test',
    })
    expect(r.body.data.contexte).toContain('Débordement signalé')
    // Aucune donnée interne ni prix dans le document
    const json = JSON.stringify(r.body.data)
    expect(json).not.toContain('mauvais payeur')
    expect(json).not.toContain('1234')
    expect(json).not.toMatch(/montant|prix|budget|cout|marge/i)
    // Ni devis, ni facture, ni changement sur l'intervention
    expect(await prisma.devis.count()).toBe(avant.devis)
    expect(await prisma.facture.count()).toBe(avant.factures)
    const apres = await prisma.intervention.findUniqueOrThrow({ where: { id: interSansOs } })
    expect({ s: apres.statutADCI, p: apres.planification, i: apres.issue, f: apres.numeroFacture }).toEqual({ s: avant.inter.statutADCI, p: avant.inter.planification, i: avant.inter.issue, f: avant.inter.numeroFacture })
  })

  it('reprend l’ordre de service d’un mail rattaché, et Synthèse de visite hors dépannage', async () => {
    const r = await adv.get(`/api/rapports-photo/preremplir/${interAvecOs}`).expect(200)
    expect(r.body.data.valeurs).toMatchObject({ ordreService: 'OS-EX-047', modele: 'Synthèse de visite' })
    expect(r.body.data.brouillons).toEqual([])
  })

  it('propose de reprendre le brouillon existant', async () => {
    const r = await adv.get(`/api/rapports-photo/preremplir/${interSansOs}`).expect(200)
    expect(r.body.data.brouillons).toHaveLength(1)
    expect(r.body.data.brouillons[0].id).toBe(rapportId)
  })

  it('ajoute des photos et garde chaque texte avec sa photo au reclassement', async () => {
    let photos: { id: string }[] = []
    for (const n of [1, 2, 3]) {
      const r = await adv
        .post(`/api/rapports-photo/${rapportId}/photos`)
        .set('Content-Type', 'image/png')
        .set('X-Nom-Fichier', encodeURIComponent(`photo ${n}.png`))
        .set('X-Etape', encodeURIComponent(n === 1 ? 'AVANT' : ''))
        .send(PNG)
        .expect(201)
      photos = r.body.data.photos
    }
    expect(photos).toHaveLength(3)
    const [a, b, c] = photos.map((p) => p.id)
    await adv
      .patch(`/api/rapports-photo/${rapportId}`)
      .send({ photos: [{ id: a, etape: 'AVANT', commentaire: 'Feuilles dans le chéneau' }, { id: b, etape: 'APRÈS', commentaire: 'Naissance dégagée' }, { id: c, etape: 'ESSAI', commentaire: 'Écoulement normal' }] })
      .expect(200)
    // Reclassement : C, A, B
    const r = await adv
      .patch(`/api/rapports-photo/${rapportId}`)
      .send({ conclusion: 'Contrôle après la chute des feuilles.', photos: [{ id: c, etape: 'ESSAI', commentaire: 'Écoulement normal' }, { id: a, etape: 'AVANT', commentaire: 'Feuilles dans le chéneau' }, { id: b, etape: 'APRÈS', commentaire: 'Naissance dégagée' }] })
      .expect(200)
    expect(r.body.data.photos.map((p: { id: string; etape: string; commentaire: string; ordre: number }) => [p.id, p.etape, p.commentaire, p.ordre])).toEqual([
      [c, 'ESSAI', 'Écoulement normal', 0],
      [a, 'AVANT', 'Feuilles dans le chéneau', 1],
      [b, 'APRÈS', 'Naissance dégagée', 2],
    ])
    expect(r.body.data.conclusion).toBe('Contrôle après la chute des feuilles.')
    // La photo est servie
    const img = await conducteur.get(`/api/rapports-photo/photos/${a}`).expect(200)
    expect(img.headers['content-type']).toContain('image/png')
  })

  it('refuse un fichier qui n’est pas une photo', async () => {
    await adv.post(`/api/rapports-photo/${rapportId}/photos`).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4')).expect(400)
  })

  it('enregistre la mise en page et « Affaire suivie par »', async () => {
    const r = await adv
      .patch(`/api/rapports-photo/${rapportId}`)
      .send({ modele: 'Détail technique', rangeesParPage: 1, ordreService: '  ', suiviTelephone: '01 99 00 00 00', datePassage: '2026-12-14' })
      .expect(200)
    expect(r.body.data).toMatchObject({ modele: 'Détail technique', rangeesParPage: 1, ordreService: null, suiviTelephone: '01 99 00 00 00', datePassage: '2026-12-14' })
    await adv.patch(`/api/rapports-photo/${rapportId}`).send({ rangeesParPage: 3 }).expect(400)
    await adv.patch(`/api/rapports-photo/${rapportId}`).send({ montantHT: 100 }).expect(400)
  })

  it('le conducteur lit sans modifier ; la liste est ouverte aux rôles des interventions', async () => {
    const l = await conducteur.get('/api/rapports-photo').expect(200)
    expect(l.body.data.find((x: { id: string }) => x.id === rapportId)).toMatchObject({ interventionNumero: 'INT-RPH-01', nbPhotos: 3, statut: 'Brouillon' })
    await conducteur.get(`/api/rapports-photo/${rapportId}`).expect(200)
    await conducteur.patch(`/api/rapports-photo/${rapportId}`).send({ objet: 'x' }).expect(403)
    await conducteur.post('/api/rapports-photo').send({ interventionId: interSansOs }).expect(403)
  })

  it('le chargé d’affaires ne voit que les interventions de son périmètre', async () => {
    const r = await ca.get('/api/rapports-photo/dossiers?q=INT-RPH').expect(200)
    expect(r.body.data).toEqual([])
    await ca.get(`/api/rapports-photo/${rapportId}`).expect(404)
  })

  it('supprime un brouillon et ses fichiers', async () => {
    const fichiers = (await prisma.photoRapport.findMany({ where: { rapportId }, select: { fichier: true } })).map((p) => p.fichier)
    const dossier = path.resolve(process.env.RAPPORTS_PHOTO_STOCKAGE!)
    expect((await readdir(dossier)).filter((f) => fichiers.includes(f))).toHaveLength(3)
    await direction.delete(`/api/rapports-photo/${rapportId}`).expect(200)
    for (const f of fichiers) await expect(access(path.join(dossier, f))).rejects.toThrow()
    await direction.get(`/api/rapports-photo/${rapportId}`).expect(404)
  })
})

describe('Paramètres de la société', () => {
  it('reprend la maquette par défaut, modifiable par la Direction seulement', async () => {
    await prisma.reglage.deleteMany({ where: { cle: REGLAGE_SOCIETE_RAPPORT } })
    const r = await adv.get('/api/rapports-photo/societe').expect(200)
    expect(r.body.data.societe).toEqual(SOCIETE_RAPPORT_DEFAUT)
    expect(r.body.data.societe.coordonnees).toContain('SIRET : 52198420300047')
    const nouveau = { ...SOCIETE_RAPPORT_DEFAUT, nom: 'GD COUVERTURE SARL', logoEntete: `data:image/png;base64,${PNG.toString('base64')}` }
    await adv.put('/api/rapports-photo/societe').send(nouveau).expect(403)
    await direction.put('/api/rapports-photo/societe').send({ ...nouveau, logoEntete: 'javascript:alert(1)' }).expect(400)
    const m = await direction.put('/api/rapports-photo/societe').send(nouveau).expect(200)
    expect(m.body.data.societe).toMatchObject({ nom: 'GD COUVERTURE SARL', logoEntete: nouveau.logoEntete })
    const d = await direction.delete('/api/rapports-photo/societe').expect(200)
    expect(d.body.data.societe).toEqual(SOCIETE_RAPPORT_DEFAUT)
  })
})

describe('site du rapport', () => {
  it('ne répète pas le code postal et la ville, et écrit l’adresse en casse normale', async () => {
    const { siteDe } = await import('./routes.ts')
    expect(siteDe({ adresse: '59 BOULEVARD PEREIRE 75017 PARIS', codePostal: '75017', ville: 'PARIS' })).toBe('59 boulevard Pereire 75017 Paris')
    expect(siteDe({ adresse: '12 RUE DE LA PAIX', codePostal: '92230', ville: 'GENNEVILLIERS' })).toBe('12 rue de la Paix, 92230 Gennevilliers')
    expect(siteDe({ adresse: '8 allée Démo', codePostal: '92230', ville: 'Gennevilliers' })).toBe('8 allée Démo, 92230 Gennevilliers')
  })
})
