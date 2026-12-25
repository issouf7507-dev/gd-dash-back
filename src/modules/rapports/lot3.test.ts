// Rapports côté bureau (maquette GKF 6) : reformulation proposée puis acceptée (tracée avec la proposition), relance
// du technicien et compléments depuis le téléphone, reprise des photos du téléphone dans le rapport photo client et
// commentaires proposés. L'API Claude est remplacée par un faux client : aucun appel réseau. Sur la base gd_test.
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../app.ts'
import { Categorie, Planification, Role, TypeClient } from '../../generated/prisma/client.ts'
import { definirClientIa } from '../../lib/ia.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { effacerMedias, jourParis } from '../terrain/routes.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const bureau = request.agent(app)
const tel = request.agent(app)
const ids = { client: '', tech: '', inter: '', rapport: '', photo: '', rapportPhoto: '' }
const appels: { system: string; contenu: string }[] = []
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9])

const nettoyer = async () => {
  const m = await prisma.mediaTerrain.findMany({ where: { intervention: { numero: 'INT-L3-1' } }, select: { fichier: true } })
  await effacerMedias(m.map((x) => x.fichier))
  await prisma.notification.deleteMany({ where: { titre: { contains: 'INT-L3-1' } } })
  await prisma.rapportPhoto.deleteMany({ where: { intervention: { numero: 'INT-L3-1' } } })
  await prisma.heureTechnicien.deleteMany({ where: { intervention: { numero: 'INT-L3-1' } } })
  await prisma.intervention.deleteMany({ where: { numero: 'INT-L3-1' } })
  await prisma.intervenant.deleteMany({ where: { nom: 'TECH LOT TROIS' } })
  await prisma.client.deleteMany({ where: { nom: 'SYNDIC LOT TROIS' } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@lot3.test' } } })
}

beforeAll(async () => {
  await nettoyer()
  await prisma.utilisateur.create({ data: { prenom: 'Assistante', nom: 'Lot3', email: 'adci@lot3.test', role: Role.ADCI, passwordHash: await hashPassword(PASSWORD) } })
  await bureau.post('/api/auth/login').send({ email: 'adci@lot3.test', password: PASSWORD }).expect(200)
  ids.client = (await prisma.client.create({ data: { nom: 'SYNDIC LOT TROIS', type: TypeClient.SYNDIC, delaiPaiementJours: 30 } })).id
  ids.tech = (await prisma.intervenant.create({ data: { nom: 'TECH LOT TROIS', pseudo: 'Lot Trois', specialites: [], identifiantTerrain: 'lot.trois', pinTerrain: await hashPassword('2468') } })).id
  ids.inter = (
    await prisma.intervention.create({
      data: { numero: 'INT-L3-1', categorie: Categorie.COUVERTURE, clientId: ids.client, adresse: '59 bd Pereire', codePostal: '75017', ville: 'Paris', descriptif: 'Façade', commentaires: '', technicienId: ids.tech, datePassage: new Date(`${jourParis()}T00:00:00Z`), planification: Planification.PLANIFIE },
    })
  ).id
  await tel.post('/api/terrain/connexion').send({ identifiant: 'lot.trois', pin: '2468' }).expect(200)
})

afterAll(async () => {
  definirClientIa(null)
  await nettoyer()
  await prisma.$disconnect()
})

describe('Rapports côté bureau (lot 3)', () => {
  it('le téléphone envoie une photo annotée et clôture sans signature : rapport incomplet', async () => {
    ids.photo = randomUUID()
    const meta = { id: ids.photo, interventionId: ids.inter, type: 'Photo', etape: 'Constat', commentaire: 'souche fissurée gros fissures', prisLe: new Date().toISOString() }
    await tel.post('/api/terrain/medias').set('Content-Type', 'image/jpeg').set('X-Media', encodeURIComponent(JSON.stringify(meta))).send(JPEG).expect(201)
    await tel
      .patch(`/api/terrain/medias/${ids.photo}`)
      .send({ annotations: { ratio: 1.33, formes: [{ id: 'a', t: 'cercle', c: '#dc2626', pts: [[0.2, 0.2], [0.4, 0.4]], repere: 'Souche : chapeau à remplacer' }] } })
      .expect(200)
    const r = await tel
      .post(`/api/terrain/interventions/${ids.inter}/cloture`)
      .send({ id: randomUUID(), sections: { constat: 'bon alors facade y a de la matiere qui se decolle sur 8,5 ml probablement le dessus du mur', travaux: 'jai rebouché au platre', preconisations: 'faudrait mettre du zinc' }, issue: 'Facturable', cloturee: new Date().toISOString() })
      .expect(201)
    ids.rapport = r.body.data.rapportId
    const file = await bureau.get('/api/rapports').expect(200)
    const ligne = file.body.data.find((x: { id: string }) => x.id === ids.rapport)
    expect(ligne.terrain.manques).toContain('pas de signature')
    expect(ligne.terrain.relance).toBeNull()
  })

  it('reformulation : indisponible sans clé, proposée avec contrôles, acceptée et tracée avec la proposition', async () => {
    expect((await bureau.get('/api/rapports/ia').expect(200)).body.data.disponible).toBe(false)
    await bureau.post(`/api/rapports/${ids.rapport}/reformuler`).send({ mode: 'Reformuler en style client' }).expect(503)

    definirClientIa({
      beta: {
        messages: {
          parse: async (p: { system: string; messages: { content: string }[] }) => {
            appels.push({ system: p.system, contenu: p.messages[0].content })
            const photos = p.system.includes('Pour chaque photo')
            return {
              stop_reason: 'end_turn',
              parsed_output: photos
                ? { photos: [{ id: JSON.parse(p.messages[0].content.split('<photos>\n')[1].split('\n</photos>')[0])[0].id, commentaire: ' Souche de cheminée : fissures importantes. ' }, { id: 'inconnu', commentaire: 'x' }] }
                : // Le faux modèle « oublie » la longueur 8,5 : le contrôle indépendant doit le voir
                  { constat: 'Décollement de matière en façade, probablement dû au dessus du mur.', travaux: 'Rebouchage au plâtre.', preconisations: 'Habillage zinc des dessus de mur.', motsDouteux: [{ mot: 'touche', suggestion: 'souche' }], hypothesesGardees: true, ajouts: [] },
            }
          },
        },
      },
    } as never)
    expect((await bureau.get('/api/rapports/ia').expect(200)).body.data.disponible).toBe(true)
    const p = await bureau.post(`/api/rapports/${ids.rapport}/reformuler`).send({ mode: 'Reformuler en style client', ton: 'Particulier (plus simple)', longueur: 'Plus court' }).expect(200)
    const prop = p.body.data
    expect(prop.texte).toBe('Constat : Décollement de matière en façade, probablement dû au dessus du mur.\n\nTravaux réalisés : Rebouchage au plâtre.\n\nPréconisations : Habillage zinc des dessus de mur.')
    expect(prop.controles).toEqual(
      expect.arrayContaining([
        { ok: true, texte: 'Aucun constat, travaux ou matériau ajouté' },
        { ok: false, texte: 'Nombres absents de la proposition : 8,5' },
        { ok: true, texte: 'Hypothèses du technicien gardées comme hypothèses' },
      ]),
    )
    expect(prop.motsDouteux).toEqual([{ mot: 'touche', suggestion: 'souche' }])
    // Le texte du technicien est passé comme donnée, avec le ton demandé
    expect(appels[0].contenu).toContain('<texte_du_technicien>')
    expect(appels[0].system).toContain('particulier')
    expect(appels[0].system).toContain('Raccourcis')

    await bureau.patch(`/api/rapports/${ids.rapport}`).send({ texte: prop.texte, motif: 'Reformulation acceptée (ton particulier)', propositionIa: prop.texte }).expect(200)
    const c = await prisma.correctionRapport.findFirstOrThrow({ where: { rapportId: ids.rapport } })
    expect(c.propositionIa).toBe(prop.texte)
    const fiche = await bureau.get(`/api/rapports/intervention/${ids.inter}`).expect(200)
    expect(fiche.body.data.rapport.corrections[0].propositionIa).toBe(prop.texte)
    // Le technicien voit la version retenue par le bureau
    const j = await tel.get('/api/terrain/journee').expect(200)
    expect(j.body.data.interventions[0].versionBureau).toBe(prop.texte)
  })

  it('relance du technicien : visible sur le téléphone, complétée avec une signature, bureau prévenu', async () => {
    await bureau.post(`/api/rapports/${ids.rapport}/relance`).send({ message: 'Il manque la signature du gardien' }).expect(200)
    let j = await tel.get('/api/terrain/journee').expect(200)
    expect(j.body.data.interventions[0].relance).toMatchObject({ message: 'Il manque la signature du gardien' })
    const sig = { id: randomUUID(), interventionId: ids.inter, type: 'Signature', prisLe: new Date().toISOString() }
    await tel.post('/api/terrain/medias').set('Content-Type', 'image/png').set('X-Media', encodeURIComponent(JSON.stringify(sig))).send(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])).expect(201)
    await tel.post(`/api/terrain/interventions/${ids.inter}/complement`).send({ id: randomUUID() }).expect(200)
    j = await tel.get('/api/terrain/journee').expect(200)
    expect(j.body.data.interventions[0].relance).toBeNull()
    const file = await bureau.get('/api/rapports').expect(200)
    const ligne = file.body.data.find((x: { id: string }) => x.id === ids.rapport)
    expect(ligne.terrain.manques).not.toContain('pas de signature')
    expect(ligne.terrain.relance.completeLe).not.toBeNull()
    expect(await prisma.notification.count({ where: { type: 'rapport-complete', titre: { contains: 'INT-L3-1' }, utilisateur: { email: 'adci@lot3.test' } } })).toBe(1)
  })

  it('rapport photo client : reprise des photos du téléphone (une fois), note de départ, commentaires proposés', async () => {
    ids.rapportPhoto = (await bureau.post('/api/rapports-photo').send({ interventionId: ids.inter }).expect(201)).body.data.id
    const prop = await bureau.get(`/api/rapports-photo/${ids.rapportPhoto}/photos-terrain`).expect(200)
    expect(prop.body.data).toEqual([expect.objectContaining({ id: ids.photo, etape: 'Constat', annotee: true, reperes: ['1. Souche : chapeau à remplacer'], dejaReprise: false })])

    const envoyer = () => bureau.post(`/api/rapports-photo/${ids.rapportPhoto}/photos`).set('Content-Type', 'image/jpeg').set('X-Etape', 'Constat').set('X-Media-Terrain', ids.photo).send(JPEG)
    const r = await envoyer().expect(201)
    expect(r.body.data.photos[0]).toMatchObject({ etape: 'Constat', commentaire: 'souche fissurée gros fissures', mediaTerrainId: ids.photo })
    await envoyer().expect(409)
    expect((await bureau.get(`/api/rapports-photo/${ids.rapportPhoto}/photos-terrain`).expect(200)).body.data[0].dejaReprise).toBe(true)

    const c = await bureau.post(`/api/rapports-photo/${ids.rapportPhoto}/commentaires-ia`).send({}).expect(200)
    expect(c.body.data.photos).toEqual([{ id: r.body.data.photos[0].id, commentaire: 'Souche de cheminée : fissures importantes.' }])
    const dernier = appels[appels.length - 1].contenu
    expect(dernier).toContain('Souche : chapeau à remplacer')
    expect(dernier).toContain('Rebouchage au plâtre')
  })

  it('le bureau enregistre la transcription d’une dictée (faite dans son navigateur)', async () => {
    const id = randomUUID()
    await prisma.mediaTerrain.create({ data: { id, intervenantId: ids.tech, interventionId: ids.inter, type: 'AUDIO', section: 'constat', dureeSecondes: 12, prisLe: new Date(), typeMime: 'audio/webm', taille: 10, fichier: `${id}.webm` } })
    await bureau.put(`/api/rapports/medias/${id}/transcription`).send({ texte: '  Tuiles cassées côté rue.  ' }).expect(200)
    const fiche = await bureau.get(`/api/rapports/intervention/${ids.inter}`).expect(200)
    expect(fiche.body.data.rapport.terrain.medias.find((m: { id: string }) => m.id === id).transcription).toBe('Tuiles cassées côté rue.')
    // Pas sur une photo, ni sans être connecté au bureau
    await bureau.put(`/api/rapports/medias/${ids.photo}/transcription`).send({ texte: 'x' }).expect(404)
    await tel.put(`/api/rapports/medias/${id}/transcription`).send({ texte: 'x' }).expect(401)
  })
})
