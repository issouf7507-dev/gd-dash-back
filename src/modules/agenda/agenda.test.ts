// Google Agenda : contenu des événements, jeton du compte de service, synchronisation par comparaison (Google simulé).
import { createVerify, generateKeyPairSync } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { lireCompteService, jetonGoogle } from '../../lib/google.ts'
import { prisma } from '../../lib/prisma.ts'
import { evenementChantier, evenementIntervention, idEvenement } from './evenements.ts'
import { synchroniser, type ConfigAgenda } from './sync.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const CLE = { client_email: 'gd-agenda@projet.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }

/** Google simulé : un agenda en mémoire par identifiant ; chaque appel est noté */
function fauxGoogle({ echec = false } = {}) {
  const agenda = new Map<string, Record<string, unknown>>()
  const appels: string[] = []
  const espion = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const u = String(url).split('?')[0]
    const methode = init?.method ?? 'GET'
    if (u.includes('oauth2')) return Response.json({ access_token: 'jeton', expires_in: 3600 })
    appels.push(`${methode} ${u.replace('https://www.googleapis.com/calendar/v3', '')}`)
    if (echec) return Response.json({ error: { message: 'Quota dépassé' } }, { status: 403 })
    const id = u.split('/events/')[1]
    if (methode === 'PUT') {
      if (!agenda.has(id)) return Response.json({ error: { message: 'Not Found' } }, { status: 404 })
      agenda.set(id, JSON.parse(String(init!.body)))
      return Response.json({})
    }
    if (methode === 'POST') {
      const e = JSON.parse(String(init!.body)) as { id: string }
      agenda.set(e.id, e)
      return Response.json(e)
    }
    if (methode === 'DELETE') return new Response(null, { status: agenda.delete(id) ? 204 : 410 })
    return new Response(null, { status: 400 })
  })
  return { agenda, appels, espion }
}

const cfg = (agendaChantiers = ''): ConfigAgenda => ({
  token: async () => 'jeton',
  compte: CLE.client_email,
  agendaInterventions: 'interventions@group.calendar.google.com',
  agendaChantiers,
  appUrl: 'https://gd.exemple.fr',
  aujourdhui: new Date('2026-12-05T00:00:00Z'),
})

let client = ''
let technicien = ''

beforeAll(async () => {
  await prisma.evenementAgenda.deleteMany()
  await prisma.facture.deleteMany()
  await prisma.demandeMail.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.importMail.deleteMany()
  await prisma.devis.deleteMany()
  await prisma.intervenant.deleteMany()
  await prisma.client.deleteMany()
  client = (await prisma.client.create({ data: { nom: 'ATRIUM' } })).id
  technicien = (await prisma.intervenant.create({ data: { nom: 'TRAORE Hamady', pseudo: 'Hamady', specialites: [] } })).id
})

afterEach(() => vi.restoreAllMocks())
afterAll(async () => {
  await prisma.evenementAgenda.deleteMany()
  await prisma.chantier.deleteMany()
  await prisma.intervention.deleteMany()
  await prisma.intervenant.deleteMany()
  await prisma.client.deleteMany()
  await prisma.$disconnect()
})

const intervention = (numero: string, jour: string | null, extra: object = {}) =>
  prisma.intervention.create({
    data: {
      numero,
      categorie: 'COUVERTURE',
      clientId: client,
      adresse: '12 rue de la Paix',
      codePostal: '75002',
      ville: 'Paris',
      descriptif: 'Reprise de la gouttière',
      commentaires: '',
      technicienId: technicien,
      budgetAlloue: 1234.56,
      datePassage: jour ? new Date(`${jour}T00:00:00Z`) : null,
      ...extra,
    },
  })

describe('contenu des événements', () => {
  it('identifiant stable accepté par Google, journée entière, sans montant', () => {
    expect(idEvenement('intervention', 'cmwz7vwg30001i44jf1b5a177')).toMatch(/^[a-v0-9]{5,1024}$/)
    expect(idEvenement('intervention', 'abc')).toBe(idEvenement('intervention', 'abc'))
    expect(idEvenement('intervention', 'abc')).not.toBe(idEvenement('chantier', 'abc'))
    const e = evenementIntervention(
      {
        id: 'x1',
        numero: 'INT26-0042',
        categorie: 'Couverture',
        planification: 'Planifié',
        validation: 'À valider',
        datePassage: new Date('2026-12-31T00:00:00Z'),
        heureDebut: null,
        heureFin: null,
        adresse: '12 rue de la Paix',
        codePostal: '75002',
        ville: 'Paris',
        descriptif: 'Gouttière',
        commentaires: '',
        numeroDevis: 'DGD26-0506',
        client: 'ATRIUM',
        technicien: 'Hamady',
        equipe: ['Lucas'],
      },
      'https://gd.exemple.fr',
    )
    expect(e).toMatchObject({
      summary: 'INT26-0042 · ATRIUM · Couverture (à valider)',
      location: '12 rue de la Paix, 75002 Paris',
      start: { date: '2026-12-31' },
      end: { date: '2027-01-01' },
    })
    expect(e.description).toContain('Technicien : Hamady')
    expect(e.description).toContain('https://gd.exemple.fr/interventions/x1')
  })

  const base = {
    id: 'x2',
    numero: 'INT26-0043',
    categorie: 'Couverture',
    planification: 'Planifié',
    validation: 'Validée',
    datePassage: new Date('2026-12-15T00:00:00Z'),
    heureDebut: '09:30' as string | null,
    heureFin: '11:00' as string | null,
    adresse: '59 bd Pereire',
    codePostal: '75017',
    ville: 'Paris',
    descriptif: '',
    commentaires: '',
    numeroDevis: null,
    client: 'ATRIUM',
    technicien: null,
    equipe: [],
  }

  it('intervention avec plage horaire : à l’heure (heure de Paris), 1 h par défaut s’il manque la fin', () => {
    const e = evenementIntervention(base, 'https://gd.exemple.fr')
    expect(e.start).toEqual({ dateTime: '2026-12-15T09:30:00', timeZone: 'Europe/Paris' })
    expect(e.end).toEqual({ dateTime: '2026-12-15T11:00:00', timeZone: 'Europe/Paris' })
    expect(e.description).toContain('Plage horaire : 09:30 – 11:00')
    expect(evenementIntervention({ ...base, heureFin: null }, 'https://gd.exemple.fr').end).toEqual({ dateTime: '2026-12-15T10:30:00', timeZone: 'Europe/Paris' })
  })

  it('chantier : à l’heure sur un jour, en journées entières sur plusieurs jours (horaires dans la description)', () => {
    const chantier = {
      id: 'c1',
      numero: 'CHT26-2929',
      type: 'Petit chantier',
      designation: null,
      categorie: 'Couverture',
      statut: 'À venir',
      validation: 'Validée',
      dateDebut: new Date('2026-12-15T00:00:00Z'),
      dateFin: null as Date | null,
      heureDebut: '08:00',
      heureFin: '17:30',
      adresse: '16 bd de Magenta',
      codePostal: '75010',
      ville: 'Paris',
      devisNumeros: [],
      client: 'ATRIUM',
      chef: null,
      equipe: [],
    }
    expect(evenementChantier(chantier, 'https://gd.exemple.fr').start).toEqual({ dateTime: '2026-12-15T08:00:00', timeZone: 'Europe/Paris' })
    const long = evenementChantier({ ...chantier, dateFin: new Date('2026-12-18T00:00:00Z') }, 'https://gd.exemple.fr')
    expect(long).toMatchObject({ start: { date: '2026-12-15' }, end: { date: '2026-12-19' } })
    expect(long.description).toContain('Horaires : 08:00 – 17:30')
  })
})

describe('compte de service', () => {
  it('lit la clé (JSON brut ou base64) et signe un jeton que Google peut vérifier', async () => {
    expect(lireCompteService(Buffer.from(JSON.stringify(CLE)).toString('base64')).client_email).toBe(CLE.client_email)
    expect(() => lireCompteService('{"type":"autre"}')).toThrow(/client_email/)
    let assertion = ''
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      assertion = new URLSearchParams(String(init!.body)).get('assertion')!
      return Response.json({ access_token: 'ya29.test', expires_in: 3600 })
    })
    const token = jetonGoogle(lireCompteService(JSON.stringify(CLE)), 'https://www.googleapis.com/auth/calendar.events')
    expect(await token()).toBe('ya29.test')
    expect(await token()).toBe('ya29.test') // gardé en mémoire : un seul appel
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)
    const [entete, charge, signature] = assertion.split('.')
    expect(JSON.parse(Buffer.from(charge, 'base64url').toString())).toMatchObject({ iss: CLE.client_email, scope: 'https://www.googleapis.com/auth/calendar.events' })
    expect(createVerify('RSA-SHA256').update(`${entete}.${charge}`).verify(publicKey, Buffer.from(signature, 'base64url'))).toBe(true)
  })
})

describe('synchronisation', () => {
  it('crée les événements datés, ignore les interventions sans date ou annulées', async () => {
    const g = fauxGoogle()
    const a = await intervention('INT-A', '2026-12-03')
    await intervention('INT-SANS-DATE', null)
    await intervention('INT-ANNULEE', '2026-12-04', { planification: 'ANNULE' })
    const bilan = await synchroniser(cfg())
    expect(bilan).toEqual({ ecrits: 1, retires: 0, inchanges: 0, erreurs: 0 })
    const e = g.agenda.get(idEvenement('intervention', a.id))!
    expect(e).toMatchObject({ summary: 'INT-A · ATRIUM · Couverture (à valider)', start: { date: '2026-12-03' } })
    expect(JSON.stringify(e)).not.toContain('1234')
    // Rien n'a changé : aucun appel à Google
    g.appels.length = 0
    expect(await synchroniser(cfg())).toMatchObject({ ecrits: 0, inchanges: 1 })
    expect(g.appels).toEqual([])
  })

  it('fichiers du Drive : en pièces jointes de l’événement, retirés de l’agenda quand on les retire', async () => {
    const g = fauxGoogle()
    const i = await intervention('INT-PJ', '2026-12-08')
    await synchroniser(cfg())
    const id = idEvenement('intervention', i.id)
    expect(g.agenda.get(id)).toMatchObject({ attachments: [] })
    expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('supportsAttachments=true'))).toBe(true)

    const f = await prisma.fichierDrive.create({
      data: { interventionId: i.id, fichierId: 'drv-1', nom: 'Photos toiture.pdf', typeMime: 'application/pdf', url: 'https://drive.google.com/file/d/drv-1/view', icone: 'https://drive-thirdparty.googleusercontent.com/16/type/application/pdf' },
    })
    expect(await synchroniser(cfg())).toMatchObject({ ecrits: 1 })
    expect(g.agenda.get(id)).toMatchObject({
      attachments: [{ fileUrl: 'https://drive.google.com/file/d/drv-1/view', title: 'Photos toiture.pdf', mimeType: 'application/pdf', fileId: 'drv-1', iconLink: expect.stringContaining('https://') }],
    })
    // Rien de changé : pas de réécriture
    expect(await synchroniser(cfg())).toMatchObject({ ecrits: 0 })

    await prisma.fichierDrive.delete({ where: { id: f.id } })
    expect(await synchroniser(cfg())).toMatchObject({ ecrits: 1 })
    expect(g.agenda.get(id)).toMatchObject({ attachments: [] })
    await prisma.intervention.delete({ where: { id: i.id } })
    await synchroniser(cfg())
  })

  it('modification : remplace l’événement ; date retirée ou suppression : retire l’événement', async () => {
    const g = fauxGoogle()
    const b = await intervention('INT-B', '2026-12-10')
    await synchroniser(cfg())
    await prisma.intervention.update({ where: { id: b.id }, data: { datePassage: new Date('2026-12-11T00:00:00Z') } })
    expect(await synchroniser(cfg())).toMatchObject({ ecrits: 1 })
    expect(g.agenda.get(idEvenement('intervention', b.id))).toMatchObject({ start: { date: '2026-12-11' } })

    await prisma.intervention.update({ where: { id: b.id }, data: { datePassage: null } })
    expect(await synchroniser(cfg())).toMatchObject({ retires: 1 })
    expect(g.agenda.has(idEvenement('intervention', b.id))).toBe(false)

    const a = await prisma.intervention.findUniqueOrThrow({ where: { numero: 'INT-A' } })
    await prisma.intervention.delete({ where: { id: a.id } })
    expect(await synchroniser(cfg())).toMatchObject({ retires: 1 })
    expect(await prisma.evenementAgenda.count()).toBe(0)
  })

  it('chantiers sur leur plage, dans leur agenda, seulement s’il est configuré', async () => {
    const g = fauxGoogle()
    const c = await prisma.chantier.create({
      data: {
        numero: 'CHT-1',
        devisNumeros: [],
        adresse: '1 rue',
        clientId: client,
        categorie: 'COUVERTURE',
        equipes: '',
        technicienId: technicien,
        dateDebut: new Date('2026-12-07T00:00:00Z'),
        dateFin: new Date('2026-12-18T00:00:00Z'),
      },
    })
    await synchroniser(cfg())
    expect(g.agenda.has(idEvenement('chantier', c.id))).toBe(false)
    await synchroniser(cfg('chantiers@group.calendar.google.com'))
    expect(g.agenda.get(idEvenement('chantier', c.id))).toMatchObject({ start: { date: '2026-12-07' }, end: { date: '2026-12-19' } })
    expect(g.appels.some((x) => x.includes(encodeURIComponent('chantiers@group.calendar.google.com')))).toBe(true)
    await prisma.chantier.delete({ where: { id: c.id } })
    await synchroniser(cfg('chantiers@group.calendar.google.com'))
  })

  it('visites de devis planifiées : à l’heure de la plage, journée entière sans heure, retirées une fois annulées', async () => {
    const g = fauxGoogle()
    const devis = (numero: string, extra: object) =>
      prisma.devis.create({ data: { numero, categorie: 'COUVERTURE', clientId: client, adresse: '5 rue', descriptif: 'Visite toiture', commentaires: '', ...extra } })
    const avecHeure = await devis('DGD-1', { datePassage: new Date('2026-12-14T00:00:00Z'), heureDebut: '08:30', heureFin: '10:00' })
    const debutSeul = await devis('DGD-2', { datePassage: new Date('2026-12-15T00:00:00Z'), heureDebut: '14:00' })
    const sansHeure = await devis('DGD-3', { datePassage: new Date('2026-12-16T00:00:00Z') })
    await devis('DGD-NON-PLANIFIE', {})
    await synchroniser(cfg())
    const paris = (h: string) => ({ dateTime: h, timeZone: 'Europe/Paris' })
    expect(g.agenda.get(idEvenement('devis', avecHeure.id))).toMatchObject({
      summary: 'Visite devis DGD-1 · ATRIUM · Couverture',
      start: paris('2026-12-14T08:30:00'),
      end: paris('2026-12-14T10:00:00'),
    })
    expect(g.agenda.get(idEvenement('devis', debutSeul.id))).toMatchObject({ start: paris('2026-12-15T14:00:00'), end: paris('2026-12-15T15:00:00') })
    expect(g.agenda.get(idEvenement('devis', sansHeure.id))).toMatchObject({ start: { date: '2026-12-16' }, end: { date: '2026-12-17' } })
    expect(await prisma.evenementAgenda.count({ where: { source: 'devis' } })).toBe(3)

    // Agenda à part pour les devis, s'il est configuré ; annulé : retiré
    await synchroniser({ ...cfg(), agendaDevis: 'devis@group.calendar.google.com' })
    expect(g.appels.some((x) => x.includes(encodeURIComponent('devis@group.calendar.google.com')))).toBe(true)
    await prisma.devis.update({ where: { id: avecHeure.id }, data: { statutADCI: 'ANNULE' } })
    expect(await synchroniser({ ...cfg(), agendaDevis: 'devis@group.calendar.google.com' })).toMatchObject({ retires: 1 })
    await prisma.devis.deleteMany()
    await synchroniser(cfg())
    expect(await prisma.evenementAgenda.count({ where: { source: 'devis' } })).toBe(0)
  })

  it('échec chez Google : noté, puis réessayé au tour suivant', async () => {
    fauxGoogle({ echec: true })
    const d = await intervention('INT-D', '2026-12-15')
    expect(await synchroniser(cfg())).toMatchObject({ erreurs: 1 })
    expect(await prisma.evenementAgenda.findFirstOrThrow({ where: { sourceId: d.id } })).toMatchObject({ erreur: expect.stringContaining('Quota dépassé') })
    vi.restoreAllMocks()
    const g = fauxGoogle()
    expect(await synchroniser(cfg())).toMatchObject({ ecrits: 1, erreurs: 0 })
    expect(g.agenda.has(idEvenement('intervention', d.id))).toBe(true)
    expect(await prisma.evenementAgenda.findFirstOrThrow({ where: { sourceId: d.id } })).toMatchObject({ erreur: null })
  })
})

describe('horizon', () => {
  it('ni l’historique (plus de 60 jours), ni les interventions annulées côté ADCI, ni les chantiers finis depuis longtemps', async () => {
    await prisma.evenementAgenda.deleteMany()
    await prisma.intervention.deleteMany()
    await prisma.chantier.deleteMany()
    const g = fauxGoogle()
    const recente = await intervention('INT-RECENTE', '2026-10-10')
    await intervention('INT-ANCIENNE', '2026-09-01')
    await intervention('INT-ANNULEE-ADCI', '2026-12-20', { statutADCI: 'ANNULE' })
    const chantier = (numero: string, debut: string, fin: string | null) =>
      prisma.chantier.create({
        data: { numero, devisNumeros: [], adresse: 'x', clientId: client, categorie: 'COUVERTURE', equipes: '', dateDebut: new Date(`${debut}T00:00:00Z`), dateFin: fin ? new Date(`${fin}T00:00:00Z`) : null },
      })
    const enCours = await chantier('CHT-EN-COURS', '2026-01-10', '2027-02-01')
    await chantier('CHT-FINI', '2026-01-10', '2026-03-01')
    await chantier('CHT-ANCIEN-SANS-FIN', '2026-02-01', null)
    await synchroniser(cfg('chantiers@group.calendar.google.com'))
    expect([...g.agenda.keys()].sort()).toEqual([idEvenement('chantier', enCours.id), idEvenement('intervention', recente.id)].sort())
  })
})
