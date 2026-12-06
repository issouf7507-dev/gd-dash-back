// Lecture de l'agenda Google pour le Planning (Google simulé) : conversion des dates, filtrage, cache.
import request from 'supertest'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../app.ts'
import { Role } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { lireRendezVous, rendezVous, texteBrut, viderCacheRendezVous } from './lecture.ts'
import { lancerSynchro, type ConfigAgenda } from './sync.ts'

const cfg: ConfigAgenda = {
  token: async () => 'jeton',
  compte: 'gd-agenda@projet.iam.gserviceaccount.com',
  agendaInterventions: 'gd.couv@gmail.com',
  agendaChantiers: 'gd.couv@gmail.com',
  appUrl: 'https://gd.exemple.fr',
}

afterEach(() => {
  vi.restoreAllMocks()
  viderCacheRendezVous()
})

describe('conversion', () => {
  it('journée entière : fin exclue chez Google, incluse ici', () => {
    expect(rendezVous({ id: 'a', summary: 'Congés', start: { date: '2026-12-21' }, end: { date: '2026-12-24' } })).toMatchObject({
      debut: '2026-12-21',
      fin: '2026-12-23',
      heure: null,
    })
  })

  it('avec horaires : jour et heure de Paris, minuit de fin ne déborde pas', () => {
    expect(rendezVous({ id: 'b', summary: 'RDV', start: { dateTime: '2026-12-07T08:30:00Z' }, end: { dateTime: '2026-12-07T10:00:00Z' } })).toMatchObject({
      debut: '2026-12-07',
      fin: '2026-12-07',
      heure: '09:30',
      heureFin: '11:00',
    })
    // 23:30 UTC le 6 = 00:30 à Paris le 7
    expect(rendezVous({ id: 'c', start: { dateTime: '2026-12-06T23:30:00Z' }, end: { dateTime: '2026-12-06T23:59:00Z' } })).toMatchObject({ debut: '2026-12-07', titre: '(Sans titre)' })
    expect(rendezVous({ id: 'd', start: { dateTime: '2026-12-07T21:00:00+01:00' }, end: { dateTime: '2026-12-08T00:00:00+01:00' } })).toMatchObject({ debut: '2026-12-07', fin: '2026-12-07' })
  })

  it('écarte les annulés et ce que l’application a envoyé', () => {
    expect(rendezVous({ id: 'e', status: 'cancelled', start: { date: '2026-12-07' } })).toBeNull()
    expect(rendezVous({ id: 'f', start: { date: '2026-12-07' }, extendedProperties: { private: { gd: 'intervention' } } })).toBeNull()
  })

  it('description HTML → texte', () => {
    expect(texteBrut('Appeler <b>M. Diallo</b><br>Code&nbsp;: 12 &amp; 14')).toBe('Appeler M. Diallo\nCode : 12 & 14')
  })
})

describe('lecture', () => {
  it('un seul appel pour un agenda commun, filtrage sur la période, cache', async () => {
    const espion = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        items: [
          { id: 'x1', summary: 'Réunion', start: { dateTime: '2026-12-08T09:00:00+01:00' }, end: { dateTime: '2026-12-08T10:00:00+01:00' }, htmlLink: 'https://calendar.google.com/x1' },
          { id: 'x2', summary: 'Hors période', start: { date: '2026-11-30' }, end: { date: '2026-12-01' } },
          { id: 'x3', summary: 'INT-1', start: { date: '2026-12-08' }, end: { date: '2026-12-09' }, extendedProperties: { private: { gd: 'intervention', gdId: '1' } } },
        ],
      }),
    )
    const r = await lireRendezVous(cfg, '2026-12-07', '2026-12-13')
    expect(r).toEqual([expect.objectContaining({ id: 'x1', titre: 'Réunion', debut: '2026-12-08', heure: '09:00', lien: 'https://calendar.google.com/x1' })])
    expect(espion).toHaveBeenCalledTimes(1)
    expect(String(espion.mock.calls[0][0])).toContain('/calendars/gd.couv%40gmail.com/events?')
    await lireRendezVous(cfg, '2026-12-07', '2026-12-13')
    expect(espion).toHaveBeenCalledTimes(1)
  })

  it('un échec n’est pas gardé en cache', async () => {
    const espion = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ error: { message: 'Forbidden' } }, { status: 403 }))
    await expect(lireRendezVous(cfg, '2026-12-07', '2026-12-13')).rejects.toThrow('Google 403 : Forbidden')
    espion.mockResolvedValueOnce(Response.json({ items: [] }))
    expect(await lireRendezVous(cfg, '2026-12-07', '2026-12-13')).toEqual([])
  })
})

describe('GET /api/agenda/rendez-vous', () => {
  afterAll(async () => {
    await prisma.utilisateur.deleteMany({ where: { email: 'rdv-charge@test.local' } })
    await prisma.$disconnect()
  })

  it('ouverte à tout utilisateur connecté ; période contrôlée ; liste vide si la synchronisation est coupée', async () => {
    const app = createApp()
    await request(app).get('/api/agenda/rendez-vous?du=2026-12-01&au=2026-12-31').expect(401)
    await prisma.utilisateur.deleteMany({ where: { email: 'rdv-charge@test.local' } })
    await prisma.utilisateur.create({ data: { prenom: 'Rdv', nom: 'CHARGE', email: 'rdv-charge@test.local', role: Role.CHARGE_AFFAIRES, passwordHash: await hashPassword('MotDePasse-Test-123') } })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ email: 'rdv-charge@test.local', password: 'MotDePasse-Test-123' }).expect(200)
    await agent.get('/api/agenda/rendez-vous?du=2026-12-31&au=2026-12-01').expect(400)
    await agent.get('/api/agenda/rendez-vous?du=2026-01-01&au=2026-12-31').expect(400)
    const r = (await agent.get('/api/agenda/rendez-vous?du=2026-12-01&au=2026-12-31').expect(200)).body.data
    expect(r).toEqual({ actif: false, erreur: null, rendezVous: [] })
    // L'état de la synchronisation reste réservé à la Direction
    await agent.get('/api/agenda/etat').expect(403)
  })
})

describe('lecture seule (AGENDA_SYNC=lecture)', () => {
  it('aucune synchronisation : rien n’est écrit dans Google', async () => {
    const espion = vi.spyOn(globalThis, 'fetch')
    expect(await lancerSynchro({ ...cfg, ecriture: false })).toBeNull()
    expect(espion).not.toHaveBeenCalled()
  })
})
