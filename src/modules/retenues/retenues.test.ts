// Retenues de garantie (E24) : date de libération calculée (réception + délai réglable), statuts,
// lettre de demande de libération préparée à l'échéance (brouillon, jamais envoyée), sur la base gd_test.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addDays, today } from '@gd/shared/dates'
import { ajouterMois, aRelancer, dateLiberationCalculee, statutEffectif } from '@gd/shared/retenues'
import { createApp } from '../../app.ts'
import { Role, StatutFacture, TypeClient } from '../../generated/prisma/client.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
let direction: ReturnType<typeof request.agent>
let conducteur: ReturnType<typeof request.agent>
const ids = { client: '', chantier: '', autreChantier: '', facture1: '', facture2: '', factureAutre: '' }

const nettoyer = async () => {
  await prisma.retenueGarantie.deleteMany({ where: { OR: [{ chantier: { numero: { startsWith: 'CHT-RG' } } }, { client: { nom: 'SYNDIC RETENUE' } }] } })
  await prisma.facture.deleteMany({ where: { numero: { startsWith: 'FAC-RG' } } })
  await prisma.chantier.deleteMany({ where: { numero: { startsWith: 'CHT-RG' } } })
  await prisma.client.deleteMany({ where: { nom: 'SYNDIC RETENUE' } })
  await prisma.reglage.deleteMany({ where: { cle: { startsWith: 'retenues.' } } })
  await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '@retenue.test' } } })
}

beforeAll(async () => {
  await nettoyer()
  const hash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'Retenue', email: 'dir@retenue.test', role: Role.DIRECTION, passwordHash: hash } })
  await prisma.utilisateur.create({ data: { prenom: 'Cond', nom: 'Retenue', email: 'cond@retenue.test', role: Role.CONDUCTEUR, passwordHash: hash } })
  ids.client = (
    await prisma.client.create({
      data: { nom: 'SYNDIC RETENUE', type: TypeClient.SYNDIC, retenueGarantiePct: 5, emailFacturation: 'compta@syndic-retenue.fr', adresse: '8 rue de la Paix', codePostal: '75002', ville: 'Paris' },
    })
  ).id
  const chantier = (numero: string) =>
    prisma.chantier.create({ data: { numero, designation: 'Réfection de la couverture', devisNumeros: [], adresse: '3 rue Foch', codePostal: '75016', ville: 'Paris', clientId: ids.client, categorie: 'COUVERTURE', equipes: '', montantMarcheHT: 20000 } })
  ids.chantier = (await chantier('CHT-RG1')).id
  ids.autreChantier = (await chantier('CHT-RG2')).id
  const facture = (numero: string, chantierId: string, montantTTC: number, statut: StatutFacture = StatutFacture.VALIDEE) =>
    prisma.facture.create({ data: { numero, chantierId, clientId: ids.client, situation: 'S1', dateFacture: new Date('2026-01-15'), montantTTC, statut } })
  ids.facture1 = (await facture('FAC-RG1', ids.chantier, 8000)).id
  ids.facture2 = (await facture('FAC-RG2', ids.chantier, 4000)).id
  await facture('FAC-RG3', ids.chantier, 99999, StatutFacture.ANNULEE)
  ids.factureAutre = (await facture('FAC-RG4', ids.autreChantier, 1000)).id
  direction = request.agent(app)
  await direction.post('/api/auth/login').send({ email: 'dir@retenue.test', password: PASSWORD }).expect(200)
  conducteur = request.agent(app)
  await conducteur.post('/api/auth/login').send({ email: 'cond@retenue.test', password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('Règles communes', () => {
  it('calcule la date de libération : réception + 12 mois, fin de mois respectée', () => {
    expect(dateLiberationCalculee('2025-06-30')).toBe('2026-06-30')
    expect(dateLiberationCalculee('2024-02-29')).toBe('2025-02-28')
    expect(dateLiberationCalculee('2025-08-31', 6)).toBe('2026-02-28')
    expect(ajouterMois('2025-11-15', 2)).toBe('2026-01-15')
    expect(dateLiberationCalculee(null)).toBeNull()
  })

  it('passe « À réclamer » à l’échéance et signale une réclamation à relancer', () => {
    expect(statutEffectif('Retenue', '2026-06-30', '2026-06-29')).toBe('Retenue')
    expect(statutEffectif('Retenue', '2026-06-30', '2026-06-30')).toBe('À réclamer')
    expect(statutEffectif('Réclamée', '2026-06-30', '2026-12-01')).toBe('Réclamée')
    expect(aRelancer({ statut: 'Réclamée', reclameeLe: '2026-01-01', relanceLe: null }, '2026-01-31')).toBe(true)
    expect(aRelancer({ statut: 'Réclamée', reclameeLe: '2026-01-01', relanceLe: '2026-01-20' }, '2026-01-31')).toBe(false)
  })
})

describe('Retenues de garantie', () => {
  it('propose le montant d’après le taux de la fiche client et les factures du chantier', async () => {
    const r = await direction.get('/api/retenues-garantie/proposition').query({ chantierId: ids.chantier }).expect(200)
    // 5 % des factures non annulées (8 000 + 4 000 TTC)
    expect(r.body.data).toMatchObject({ clientId: ids.client, tauxPct: 5, base: 12000, montant: 600, delaiLiberationMois: 12 })
    const f = await direction.get('/api/retenues-garantie/proposition').query({ factureId: ids.facture1 }).expect(200)
    expect(f.body.data).toMatchObject({ chantierId: ids.chantier, base: 8000, montant: 400 })
  })

  it('calcule la date de libération et passe « À réclamer » à l’échéance', async () => {
    const reception = addDays(today(), -400)
    const r = await direction.post('/api/retenues-garantie').send({ chantierId: ids.chantier, montant: 600, tauxPct: 5, dateReception: reception }).expect(201)
    expect(r.body.data).toMatchObject({
      clientId: ids.client,
      clientNom: 'SYNDIC RETENUE',
      chantierNumero: 'CHT-RG1',
      montant: 600,
      dateReception: reception,
      dateLiberation: ajouterMois(reception, 12),
      dateLiberationManuelle: false,
      statut: 'Retenue',
      statutEffectif: 'À réclamer',
    })

    // Réception récente : pas encore libérable
    const recente = await direction.post('/api/retenues-garantie').send({ factureId: ids.facture2, montant: 200, dateReception: today() }).expect(201)
    expect(recente.body.data).toMatchObject({ chantierId: ids.chantier, factureNumero: 'FAC-RG2', dateLiberation: ajouterMois(today(), 12), statutEffectif: 'Retenue' })

    // La date suit la réception, sauf si elle est saisie à la main (réserves notifiées) ; vidée, elle redevient calculée
    const id = recente.body.data.id
    const p1 = await direction.patch(`/api/retenues-garantie/${id}`).send({ dateReception: '2026-03-10' }).expect(200)
    expect(p1.body.data.dateLiberation).toBe('2027-03-10')
    const p2 = await direction.patch(`/api/retenues-garantie/${id}`).send({ dateLiberation: '2027-09-01', reserves: 'Solin à reprendre' }).expect(200)
    expect(p2.body.data).toMatchObject({ dateLiberation: '2027-09-01', dateLiberationManuelle: true, dateLiberationCalculee: '2027-03-10' })
    const p3 = await direction.patch(`/api/retenues-garantie/${id}`).send({ dateReception: '2026-04-01' }).expect(200)
    expect(p3.body.data.dateLiberation).toBe('2027-09-01')
    const p4 = await direction.patch(`/api/retenues-garantie/${id}`).send({ dateLiberation: null }).expect(200)
    expect(p4.body.data).toMatchObject({ dateLiberation: '2027-04-01', dateLiberationManuelle: false })
  })

  it('applique le délai réglé par la Direction', async () => {
    await conducteur.patch('/api/retenues-garantie/reglages').send({ 'retenues.delaiLiberationMois': 6 }).expect(403)
    const reglages = await direction.patch('/api/retenues-garantie/reglages').send({ 'retenues.delaiLiberationMois': 6 }).expect(200)
    expect(reglages.body.data).toEqual({ 'retenues.delaiLiberationMois': 6, 'retenues.relanceJours': 30 })
    const r = await direction.post('/api/retenues-garantie').send({ chantierId: ids.autreChantier, montant: 50, dateReception: '2026-01-31' }).expect(201)
    expect(r.body.data.dateLiberation).toBe('2026-07-31')
    await direction.patch('/api/retenues-garantie/reglages').send({ 'retenues.delaiLiberationMois': 12 }).expect(200)
  })

  it('refuse un taux au-delà de 5 %, une retenue sans chantier ni facture, une facture d’un autre chantier', async () => {
    await direction.post('/api/retenues-garantie').send({ chantierId: ids.chantier, montant: 100, tauxPct: 7 }).expect(400)
    await direction.post('/api/retenues-garantie').send({ montant: 100 }).expect(400)
    await direction.post('/api/retenues-garantie').send({ chantierId: ids.chantier, factureId: ids.factureAutre, montant: 100 }).expect(400)
    await direction.post('/api/retenues-garantie').send({ chantierId: 'inexistant', montant: 100 }).expect(400)
  })

  it('réservé à la facturation en écriture : le conducteur lit, n’enregistre pas', async () => {
    await conducteur.get('/api/retenues-garantie').expect(200)
    await conducteur.post('/api/retenues-garantie').send({ chantierId: ids.chantier, montant: 10 }).expect(403)
  })

  it('prépare la lettre de réclamation à l’échéance, sans l’envoyer, puis la relance', async () => {
    const liste = await direction.get('/api/retenues-garantie').expect(200)
    const echue = liste.body.data.find((x: { statutEffectif: string; chantierNumero: string }) => x.statutEffectif === 'À réclamer' && x.chantierNumero === 'CHT-RG1')
    expect(echue).toBeDefined()
    const mailsAvant = await prisma.mailEnvoye.count()

    const l = await direction.get(`/api/retenues-garantie/${echue.id}/lettre`).expect(200)
    expect(l.body.data.relance).toBe(false)
    expect(l.body.data.objet).toBe('Demande de libération de la retenue de garantie — chantier CHT-RG1')
    expect(l.body.data.email).toBe('compta@syndic-retenue.fr')
    expect(l.body.data.destinataire).toEqual(['SYNDIC RETENUE', '8 rue de la Paix', '75002 Paris'])
    expect(l.body.data.corps).toContain('600,00 €')
    expect(l.body.data.corps).toContain(`libérable depuis le ${echue.dateLiberation.split('-').reverse().join('/')}`)
    expect(l.body.data.corps).toContain('16 juillet 1971')
    expect(l.body.data.avertissements).toEqual([])
    // Brouillon seulement : aucun mail parti, statut inchangé
    expect(await prisma.mailEnvoye.count()).toBe(mailsAvant)
    expect((await direction.get(`/api/retenues-garantie/${echue.id}`).expect(200)).body.data.statut).toBe('Retenue')

    // Envoi noté par l'utilisateur : réclamée ; la lettre suivante est une relance
    const rec = await direction.post(`/api/retenues-garantie/${echue.id}/reclamation`).send({}).expect(200)
    expect(rec.body.data).toMatchObject({ statut: 'Réclamée', statutEffectif: 'Réclamée', reclameeLe: today(), aRelancer: false })
    const relance = await direction.get(`/api/retenues-garantie/${echue.id}/lettre`).expect(200)
    expect(relance.body.data.relance).toBe(true)
    expect(relance.body.data.objet).toMatch(/^Relance — /)
    const rel = await direction.post(`/api/retenues-garantie/${echue.id}/reclamation`).send({ date: today() }).expect(200)
    expect(rel.body.data).toMatchObject({ statut: 'Réclamée', relanceLe: today() })

    // Libérée : datée, plus de réclamation possible
    const lib = await direction.patch(`/api/retenues-garantie/${echue.id}`).send({ statut: 'Libérée' }).expect(200)
    expect(lib.body.data).toMatchObject({ statut: 'Libérée', statutEffectif: 'Libérée', libereeLe: today() })
    await direction.post(`/api/retenues-garantie/${echue.id}/reclamation`).send({}).expect(400)
  })

  it('signale dans la lettre ce qui est à vérifier (réserves, échéance non atteinte)', async () => {
    const liste = await direction.get('/api/retenues-garantie').expect(200)
    const avecReserves = liste.body.data.find((x: { reserves: string | null }) => x.reserves)
    const l = await direction.get(`/api/retenues-garantie/${avecReserves.id}/lettre`).expect(200)
    expect(l.body.data.avertissements.join(' ')).toContain('Réserves notifiées')
    expect(l.body.data.avertissements.join(' ')).toContain('libérable qu’à partir du')
    expect(l.body.data.corps).not.toContain('Solin')
  })
})
