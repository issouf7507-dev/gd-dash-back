// Rapports d'intervention (E06) : rapport du technicien gardé tel quel, corrections tracées, « Préparer la facture »
// qui crée une facture brouillon rattachée à l'intervention et au client sur la phase DEP, droits et périmètre.
// Sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { lignesDePhase, PHASES_DEFAUT, phaseDuType, texteFactureRapport } from '@gd/shared/rapports'
import { createApp } from '../../app.ts'
import { Categorie, NatureHeure, Role, StatutFacture, TypeClient, TypeIntervention } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let direction: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
let ca: ReturnType<typeof request.agent>
const ids = { client: '', tech: '', dep: '', rdf: '', futur: '', rapport: '', facture: '' }

const jour = (decalage: number) => new Date(new Date(Date.now() + decalage * 86_400_000).toISOString().slice(0, 10) + 'T00:00:00Z')

const nettoyer = async () => {
  await prisma.facture.deleteMany({ where: { OR: [{ numero: { startsWith: 'BR-INT-RF' } }, { numero: { startsWith: 'FGD-RF-' } }] } })
  await prisma.intervention.deleteMany({ where: { numero: { startsWith: 'INT-RF' } } })
  await prisma.intervenant.deleteMany({ where: { nom: 'TECH RAPPORT' } })
  await prisma.client.deleteMany({ where: { nom: 'SYNDIC RAPPORT' } })
  await prisma.reglage.deleteMany({ where: { cle: 'rapports.phasesIntervention' } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@rapport.test' } } })
}

const intervention = (numero: string, data: { datePassage: Date; typeIntervention?: TypeIntervention; heuresPrevues?: number }) =>
  prisma.intervention.create({
    data: {
      numero,
      categorie: Categorie.COUVERTURE,
      clientId: ids.client,
      adresse: '1 place Winston Churchill',
      codePostal: '92200',
      ville: 'Neuilly-sur-Seine',
      descriptif: 'Fuite en toiture',
      commentaires: 'Tuiles cassees remplacees, gouttiere nettoyee',
      technicienId: ids.tech,
      ...data,
    },
  })

beforeAll(async () => {
  await nettoyer()
  const passwordHash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'Rapport', email: 'dir@rapport.test', role: Role.DIRECTION, passwordHash } })
  await prisma.utilisateur.create({ data: { prenom: 'Cond', nom: 'Rapport', email: 'cond@rapport.test', role: Role.CONDUCTEUR, passwordHash } })
  await prisma.utilisateur.create({ data: { prenom: 'Ca', nom: 'Rapport', email: 'ca@rapport.test', role: Role.CHARGE_AFFAIRES, passwordHash } })
  ids.client = (await prisma.client.create({ data: { nom: 'SYNDIC RAPPORT', type: TypeClient.SYNDIC, delaiPaiementJours: 30 } })).id
  ids.tech = (await prisma.intervenant.create({ data: { nom: 'TECH RAPPORT', specialites: [] } })).id
  ids.dep = (await intervention('INT-RF1', { datePassage: jour(-7), typeIntervention: TypeIntervention.DEPANNAGE, heuresPrevues: 2 })).id
  ids.rdf = (await intervention('INT-RF2', { datePassage: jour(-3), typeIntervention: TypeIntervention.RECHERCHE_FUITE })).id
  ids.futur = (await intervention('INT-RF3', { datePassage: jour(10), typeIntervention: TypeIntervention.DEPANNAGE })).id
  // Heures pointées sur INT-RF1 : 2 h + 1,5 h productives ; les heures non productives ne sont pas facturées
  await prisma.heureTechnicien.createMany({
    data: [
      { intervenantId: ids.tech, date: jour(-7), heures: 2, nature: NatureHeure.PRODUCTIVE, interventionId: ids.dep },
      { intervenantId: ids.tech, date: jour(-7), heures: 1.5, nature: NatureHeure.PRODUCTIVE, interventionId: ids.dep },
      { intervenantId: ids.tech, date: jour(-7), heures: 4, nature: NatureHeure.NON_PRODUCTIVE, interventionId: ids.dep },
    ],
  })
  direction = request.agent(app)
  await direction.post('/api/auth/login').send({ email: 'dir@rapport.test', password: PASSWORD }).expect(200)
  conducteur = request.agent(app)
  await conducteur.post('/api/auth/login').send({ email: 'cond@rapport.test', password: PASSWORD }).expect(200)
  ca = request.agent(app)
  await ca.post('/api/auth/login').send({ email: 'ca@rapport.test', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('Règles communes', () => {
  it('choisit la phase selon le type et met les heures sur la main d’œuvre', () => {
    expect(phaseDuType('Recherche de fuite', PHASES_DEFAUT)?.code).toBe('RDF')
    expect(phaseDuType('Dépannage', PHASES_DEFAUT)?.code).toBe('DEP')
    expect(phaseDuType(null, PHASES_DEFAUT)?.code).toBe('DEP')
    const lignes = lignesDePhase(PHASES_DEFAUT[0], 3.5)
    expect(lignes.map((l) => [l.designation, l.quantite, l.prixUnitaireHT, l.tauxTVA])).toEqual([
      ['Déplacement et mise à disposition de couvreur', 1, 149, 10],
      ['Main d’œuvre compagnon et aide', 3.5, 170, 10],
    ])
  })

  it('compose le texte de tête de facture', () => {
    expect(texteFactureRapport({ numero: 'INT26-0634', datePassage: '2026-12-08', adresse: '1 rue X' }, ' Constat : tuiles. ')).toBe(
      'Rapport d’intervention n° INT26-0634 du 08/12/2026\nAdresse : 1 rue X\n\nConstat : tuiles.',
    )
  })
})

describe('Rapport reçu et corrections tracées', () => {
  it('propose un texte de départ et l’aperçu de la facture (heures pointées)', async () => {
    const fiche = (await direction.get(`/api/rapports/intervention/${ids.dep}`).expect(200)).body.data
    expect(fiche.rapport).toBeNull()
    expect(fiche.textePropose).toBe('Tuiles cassees remplacees, gouttiere nettoyee')
    expect(fiche.apercu).toMatchObject({ heures: 3.5, sourceHeures: 'pointées', bloquant: null, phase: { libelle: 'DEP 2026' } })
  })

  it('enregistre la version du technicien une seule fois', async () => {
    const r = (await conducteur.post(`/api/rapports/intervention/${ids.dep}`).send({ texte: 'Tuiles cassees remplacees, gouttiere nettoyee' }).expect(201)).body.data
    expect(r).toMatchObject({ etat: 'À relire', version: 1, texteOrigine: 'Tuiles cassees remplacees, gouttiere nettoyee', saisiParNom: 'Cond Rapport', corrections: [] })
    ids.rapport = r.id
    await direction.post(`/api/rapports/intervention/${ids.dep}`).send({ texte: 'Autre' }).expect(409)
    await direction.post(`/api/rapports/intervention/${ids.dep}`).send({ texte: '  ' }).expect(400)
  })

  it('trace chaque correction (texte avant, après, auteur, date) sans toucher à l’origine', async () => {
    const r = (
      await conducteur
        .patch(`/api/rapports/${ids.rapport}`)
        .send({ texte: 'Constat : tuiles cassées.\nTravaux réalisés : remplacement des tuiles, nettoyage de la gouttière.', motif: 'Orthographe' })
        .expect(200)
    ).body.data
    expect(r).toMatchObject({ etat: 'Corrigé', version: 2, texteOrigine: 'Tuiles cassees remplacees, gouttiere nettoyee' })
    expect(r.corrections).toHaveLength(1)
    expect(r.corrections[0]).toMatchObject({
      version: 2,
      texteAvant: 'Tuiles cassees remplacees, gouttiere nettoyee',
      texteApres: expect.stringContaining('Constat : tuiles cassées.'),
      motif: 'Orthographe',
      auteurNom: 'Cond Rapport',
    })
    expect(r.corrections[0].date).toBeTruthy()
    // Texte identique : refusé, rien n'est tracé
    await direction.patch(`/api/rapports/${ids.rapport}`).send({ texte: r.texteCorrige }).expect(400)
  })

  it('liste la file des rapports reçus, filtrable par état', async () => {
    const tous = (await direction.get('/api/rapports').expect(200)).body.data
    expect(tous.find((x: { id: string }) => x.id === ids.rapport)).toMatchObject({ interventionNumero: 'INT-RF1', clientNom: 'SYNDIC RAPPORT', technicienNom: 'TECH RAPPORT', etat: 'Corrigé' })
    const aRelire = (await direction.get(`/api/rapports?etat=${encodeURIComponent('À relire')}`).expect(200)).body.data
    expect(aRelire.some((x: { id: string }) => x.id === ids.rapport)).toBe(false)
  })
})

describe('Préparer la facture', () => {
  it('un conducteur ne prépare pas la facture ; un chargé d’affaires hors périmètre ne voit pas le rapport', async () => {
    await conducteur.post(`/api/rapports/${ids.rapport}/facture`).send({}).expect(403)
    await ca.post(`/api/rapports/${ids.rapport}/facture`).send({}).expect(404)
    await ca.get(`/api/rapports/intervention/${ids.dep}`).expect(404)
  })

  it('crée la facture brouillon rattachée à l’intervention et au client, sur la phase DEP', async () => {
    const res = (await direction.post(`/api/rapports/${ids.rapport}/facture`).send({}).expect(201)).body.data
    expect(res.factureNumero).toBe('BR-INT-RF1')
    expect(res.rapport).toMatchObject({ etat: 'Transféré en facture', factureId: res.factureId, factureStatut: 'Brouillon' })
    ids.facture = res.factureId
    const f = (await direction.get(`/api/factures/${ids.facture}`).expect(200)).body.data
    expect(f).toMatchObject({
      statut: 'Brouillon',
      interventionId: ids.dep,
      interventionNumero: 'INT-RF1',
      clientId: ids.client,
      situation: 'Facture',
      phase: 'DEP 2026',
      delaiPaiementJours: 30,
      montantHT: 744,
      montantTTC: 818.4,
    })
    expect(f.lignes.map((l: { designation: string; quantite: number; montantHT: number }) => [l.designation, l.quantite, l.montantHT])).toEqual([
      ['Déplacement et mise à disposition de couvreur', 1, 149],
      ['Main d’œuvre compagnon et aide', 3.5, 595],
    ])
    expect(f.tva).toEqual([{ taux: 10, baseHT: 744, montantTVA: 74.4 }])
    expect(f.texteRapport).toMatch(/^Rapport d’intervention n° INT-RF1 du \d{2}\/\d{2}\/\d{4}\nAdresse : 1 place Winston Churchill, 92200 Neuilly-sur-Seine\n\nConstat : tuiles cassées\./)
    // Intervention clôturée « Facturée », comme pour toute facture reliée
    expect((await prisma.intervention.findUniqueOrThrow({ where: { id: ids.dep } })).issue).toBe('FACTUREE')
    // Une seule facture par rapport
    await direction.post(`/api/rapports/${ids.rapport}/facture`).send({}).expect(409)
  })

  it('une correction après transfert met à jour le brouillon ; facture validée : rapport verrouillé', async () => {
    const r = (await direction.patch(`/api/rapports/${ids.rapport}`).send({ texte: 'Constat : tuiles cassées (3).\nTravaux réalisés : remplacement.' }).expect(200)).body.data
    expect(r).toMatchObject({ etat: 'Transféré en facture', version: 3 })
    expect(r.corrections.map((c: { version: number }) => c.version)).toEqual([2, 3])
    expect((await prisma.facture.findUniqueOrThrow({ where: { id: ids.facture } })).texteRapport).toContain('tuiles cassées (3)')
    // Le n° provisoire BR-… est remplacé par le n° définitif avant la validation
    const provisoire = await direction.patch(`/api/factures/${ids.facture}`).send({ statut: 'Validée' })
    expect(provisoire.status).toBe(400)
    expect(provisoire.body.error.message).toMatch(/provisoire/)
    await direction.patch(`/api/factures/${ids.facture}`).send({ numero: 'FGD-RF-00001', statut: 'Validée' }).expect(200)
    expect((await prisma.facture.findUniqueOrThrow({ where: { id: ids.facture } })).statut).toBe(StatutFacture.VALIDEE)
    const refus = await direction.patch(`/api/rapports/${ids.rapport}`).send({ texte: 'Encore une correction' })
    expect(refus.status).toBe(409)
    expect(refus.body.error.message).toMatch(/validée/)
    expect((await prisma.correctionRapport.count({ where: { rapportId: ids.rapport } }))).toBe(2)
    // Facture déjà validée dont le n° commence par « BR- » (importée, par exemple) : elle reste modifiable
    await prisma.facture.update({ where: { id: ids.facture }, data: { numero: 'BR-INT-RF-VALIDEE' } })
    await direction.patch(`/api/factures/${ids.facture}`).send({ statut: 'Validée', visaArchitecteNom: 'Cabinet Test' }).expect(200)
    // … mais on ne lui redonne pas un n° provisoire
    await direction.patch(`/api/factures/${ids.facture}`).send({ numero: 'BR-INT-RF-AUTRE' }).expect(400)
  })

  it('recherche de fuite : phase RECHERCHE DE FUITE ; intervention à venir : refusée', async () => {
    const rdf = (await direction.post(`/api/rapports/intervention/${ids.rdf}`).send({ texte: 'Fuite trouvée sous le solin' }).expect(201)).body.data
    const res = (await direction.post(`/api/rapports/${rdf.id}/facture`).send({}).expect(201)).body.data
    const f = await prisma.facture.findUniqueOrThrow({ where: { id: res.factureId }, include: { lignes: { orderBy: { ordre: 'asc' } } } })
    expect(f.phase).toBe('RECHERCHE DE FUITE')
    expect(f.lignes.map((l) => [l.designation, Number(l.montantHT)])).toEqual([
      ['Déplacement et frais de stationnement (Paris et petite couronne)', 70],
      ['Recherche de fuite non-destructive', 160],
    ])
    expect(Number(f.montantHT)).toBe(230)

    const futur = (await direction.post(`/api/rapports/intervention/${ids.futur}`).send({ texte: 'Rapport anticipé' }).expect(201)).body.data
    const fiche = (await direction.get(`/api/rapports/intervention/${ids.futur}`).expect(200)).body.data
    expect(fiche.apercu.bloquant).toMatch(/pas encore eu lieu/)
    await direction.post(`/api/rapports/${futur.id}/facture`).send({}).expect(409)
  })
})

describe('Réglage des phases', () => {
  it('la Direction règle les tarifs ; ils servent aux factures suivantes', async () => {
    const phases = structuredClone(PHASES_DEFAUT)
    phases[0].lignes[1].prixUnitaireHT = 175
    await conducteur.patch('/api/rapports/reglages').send({ 'rapports.phasesIntervention': phases }).expect(403)
    await direction.patch('/api/rapports/reglages').send({ 'rapports.phasesIntervention': [{ code: 'X', libelle: 'X', tauxTVA: 10, types: [], lignes: [] }] }).expect(400)
    const r = (await direction.patch('/api/rapports/reglages').send({ 'rapports.phasesIntervention': phases }).expect(200)).body.data
    expect(r['rapports.phasesIntervention'][0].lignes[1].prixUnitaireHT).toBe(175)
    const fiche = (await direction.get(`/api/rapports/intervention/${ids.futur}`).expect(200)).body.data
    expect(fiche.apercu.lignes[1].prixUnitaireHT).toBe(175)
  })
})
