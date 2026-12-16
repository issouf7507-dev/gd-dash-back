// Corrections de la recette du 15/12/2026, sur la base gd_test :
// - Demandes reçues : la pastille du menu et la synthèse de la page comptent les mêmes mails à filtres identiques ;
// - Tableaux de bord : la date du dernier import ADCI est notée (hors simulation et échec), les données manquantes signalées ;
// - Fiche client : « Tout est réglé » réservé aux clients qui ont des factures et un solde nul.
import { alertesImports, situationReglement, type EtatImportsAdci } from '@gd/shared/imports-adci'
import type { Facture } from '@gd/shared/types'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../app.ts'
import { BoiteDemande, Role, StatutDemande, TypeClient } from '../../generated/prisma/client.ts'
import { classeur } from '../../lib/classeur-test.ts'
import { hashPassword } from '../../lib/password.ts'
import { prisma } from '../../lib/prisma.ts'
import { typeImport } from './routes.ts'

if (!process.env.DATABASE_URL?.includes('/gd_test')) throw new Error('Les tests doivent tourner sur la base gd_test')

const app = createApp()
const PASSWORD = 'MotDePasse-Test-123'
const DOMAINE = '@recette-corrections.test'
const EMAILS = [`direction${DOMAINE}`, `adci${DOMAINE}`]
const PREFIXE = '<recette-compteurs-'
const CLIENT = 'CLIENT RECETTE CORRECTIONS'
const FACTURE = 'FGD26-77001'

const nettoyer = async () => {
  await prisma.demandeMail.deleteMany({ where: { messageId: { startsWith: PREFIXE } } })
  await prisma.facture.deleteMany({ where: { numero: FACTURE } })
  await prisma.client.deleteMany({ where: { nom: CLIENT } })
  await prisma.auditLog.deleteMany({ where: { entite: 'import-adci' } })
  await prisma.auditLog.deleteMany({ where: { user: { email: { endsWith: DOMAINE } } } })
  await prisma.reglage.deleteMany({ where: { cle: 'imports.fraicheurJours' } })
  await prisma.utilisateur.deleteMany({ where: { email: { in: EMAILS } } })
}

let direction: ReturnType<typeof request.agent>
let adci: ReturnType<typeof request.agent>

beforeAll(async () => {
  await nettoyer()
  const passwordHash = await hashPassword(PASSWORD)
  await prisma.utilisateur.create({ data: { prenom: 'Dir', nom: 'Recette', email: EMAILS[0], role: Role.DIRECTION, passwordHash } })
  await prisma.utilisateur.create({ data: { prenom: 'Adci', nom: 'Recette', email: EMAILS[1], role: Role.ADCI, passwordHash } })
  direction = request.agent(app)
  await direction.post('/api/auth/login').send({ email: EMAILS[0], password: PASSWORD }).expect(200)
  adci = request.agent(app)
  await adci.post('/api/auth/login').send({ email: EMAILS[1], password: PASSWORD }).expect(200)
})

afterAll(async () => {
  await nettoyer()
  await prisma.$disconnect()
})

describe('Demandes reçues : compteurs de la synthèse et du menu', () => {
  it('à filtres identiques, la pastille du menu et la synthèse comptent les mêmes mails', async () => {
    let n = 0
    const mail = (boite: BoiteDemande | null, statut: StatutDemande = StatutDemande.A_TRAITER, filId?: string) => {
      const messageId = `${PREFIXE}${++n}@test>`
      return prisma.demandeMail.create({
        data: { messageId, recuLe: new Date(Date.now() - n * 60_000), expediteur: 'Syndic <s@recette.test>', objet: `Demande ${n}`, corps: '', donnees: {}, anomalies: [], pieces: [], boite, statut, filId: filId ?? null },
      })
    }
    // Boîte Devis (dont un mail ancien sans boîte, et deux mails du même fil : deux mails comptés de part et d'autre),
    // deux réponses aux relances (boîte à part : c'était l'écart de 2 entre 332 et 330), une demande ignorée
    await mail(BoiteDemande.DEVIS)
    await mail(null)
    await mail(BoiteDemande.DEVIS, StatutDemande.A_TRAITER, 'fil-recette-1')
    await mail(BoiteDemande.DEVIS, StatutDemande.A_TRAITER, 'fil-recette-1')
    await mail(BoiteDemande.RELANCE_DEVIS)
    await mail(BoiteDemande.RELANCE_DEVIS)
    await mail(BoiteDemande.DEVIS, StatutDemande.IGNOREE)
    await mail(BoiteDemande.INTERVENTION)

    const etat = (await direction.get('/api/demandes-devis/etat').expect(200)).body.data
    const liste = (await direction.get('/api/demandes-devis').expect(200)).body.data as { boite: string; statut: string }[]
    const aTraiter = liste.filter((d) => d.statut === 'À traiter')
    const dansBoite = (b: string) => aTraiter.filter((d) => d.boite === b).length

    // Menu « Demandes reçues » (boîte Devis) = ligne « demandes de devis » de la synthèse
    expect(etat.aTraiter).toBe(dansBoite('Devis'))
    expect(etat.aTraiterRelancesDevis).toBe(dansBoite('Relance devis'))
    expect(etat.aTraiterInterventions).toBe(dansBoite('Intervention'))
    // « À traiter » de la synthèse = total des boîtes du menu
    const total =
      etat.aTraiter + etat.aTraiterInterventions + etat.aTraiterChantiers + etat.aTraiterFactures + etat.aTraiterReglements + etat.aTraiterRelancesDevis + etat.aTraiterCrChantiers + etat.aTraiterSav
    expect(total).toBe(aTraiter.length)
    // Les mails de test sont bien comptés, relances à part
    expect(dansBoite('Devis')).toBeGreaterThanOrEqual(4)
    expect(dansBoite('Relance devis')).toBeGreaterThanOrEqual(2)
  })
})

describe('Date du dernier import ADCI', () => {
  it('reconnaît les imports ADCI suivis', () => {
    expect(typeImport({ method: 'POST', originalUrl: '/api/factures/import?nouveaux=1' })).toBe('factures')
    expect(typeImport({ method: 'POST', originalUrl: '/api/chantiers/import' })).toBe('chantiers')
    expect(typeImport({ method: 'POST', originalUrl: '/api/reprise/reglements' })).toBe('reglements')
    expect(typeImport({ method: 'POST', originalUrl: '/api/reprise/detecter' })).toBeNull()
    expect(typeImport({ method: 'GET', originalUrl: '/api/factures/import' })).toBeNull()
    expect(typeImport({ method: 'POST', originalUrl: '/api/factures' })).toBeNull()
  })

  it('note l’import réussi (pas la simulation ni le refus) et le renvoie aux tableaux de bord', async () => {
    await prisma.client.create({ data: { nom: CLIENT, type: TypeClient.SYNDIC } })
    const fichier = classeur([
      ['Statut', 'Type', 'N°Facture', 'Désignation', 'Date', 'Chantier', 'Site', 'Client', 'Règlement', 'Montant HT', 'Montant TTC'],
      ['Validée', 'Facture', FACTURE, 'Toiture', '02/10/26', '', '', CLIENT, 0, 100, 120],
    ])
    const envoyer = (agent: ReturnType<typeof request.agent>, chemin: string) =>
      agent.post(chemin).set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(fichier)

    const avant = (await adci.get('/api/imports-adci').expect(200)).body.data as EtatImportsAdci
    expect(avant.imports.factures.le).toBeNull()

    await envoyer(direction, '/api/factures/import?simulation=1').expect(200)
    // Reprise réservée à la Direction et à l'Admin : refus non noté
    await envoyer(adci, '/api/reprise/reglements').expect(403)
    await envoyer(direction, '/api/factures/import').expect(200)

    // L'écriture du journal suit la réponse
    const etat = await vi.waitFor(async () => {
      const e = (await adci.get('/api/imports-adci').expect(200)).body.data as EtatImportsAdci
      if (!e.imports.factures.le) throw new Error('pas encore noté')
      return e
    })
    expect(etat.imports.factures).toMatchObject({ parNom: 'Dir Recette', lignes: 1, crees: 1, misAJour: 0 })
    expect(etat.imports.reglements.le).toBeNull()
    expect(await prisma.auditLog.count({ where: { entite: 'import-adci', entiteId: 'factures' } })).toBe(1)
    expect(etat.volumes.factures).toBeGreaterThanOrEqual(1)
    expect(etat.fraicheurJours).toBe(7)
  })

  it('délai de fraîcheur réglable par la Direction seulement', async () => {
    await adci.patch('/api/imports-adci/reglages').send({ fraicheurJours: 3 }).expect(403)
    await direction.patch('/api/imports-adci/reglages').send({ fraicheurJours: 0 }).expect(400)
    const e = (await direction.patch('/api/imports-adci/reglages').send({ fraicheurJours: 3 }).expect(200)).body.data as EtatImportsAdci
    expect(e.fraicheurJours).toBe(3)
  })

  it('signale les données manquantes ou anciennes', () => {
    const vide = { le: null, parNom: null, lignes: null, crees: null, misAJour: null }
    const imports = Object.fromEntries(['factures', 'reglements', 'relances', 'chantiers', 'devis', 'interventions', 'clients', 'contrats'].map((t) => [t, vide])) as EtatImportsAdci['imports']
    const maintenant = new Date('2026-12-16T10:00:00Z')
    const sansRien: EtatImportsAdci = { imports, volumes: { factures: 0, reglements: 0, chantiers: 0, devis: 0 }, fraicheurJours: 7 }
    const a = alertesImports(sansRien, ['factures'], maintenant)
    expect(a.map((x) => x.texte)).toEqual([expect.stringContaining('Aucune facture disponible dans GKF'), expect.stringContaining('non enregistrée')])

    const ancien: EtatImportsAdci = {
      imports: { ...imports, factures: { ...vide, le: '2026-12-01T10:00:00Z' }, chantiers: { ...vide, le: '2026-12-15T10:00:00Z' } },
      volumes: { factures: 10, reglements: 0, chantiers: 5, devis: 0 },
      fraicheurJours: 7,
    }
    expect(alertesImports(ancien, ['factures'], maintenant).map((x) => x.texte)).toEqual([expect.stringContaining('Aucun règlement'), expect.stringContaining('il y a 15 jours')])
    expect(alertesImports(ancien, ['chantiers'], maintenant)).toEqual([])
  })
})

describe('Fiche client : absence de factures et solde nul', () => {
  const facture = (montantTTC: number, regle: number, statut: Facture['statut'] = 'Validée') =>
    ({ id: 'f', numero: 'F', statut, dateFacture: '2026-10-01', delaiPaiementJours: 30, montantTTC, reglements: regle ? [{ date: '2026-10-10', montant: regle }] : [] }) as unknown as Facture

  it('distingue aucune facture, factures annulées seulement, tout réglé et reste dû', () => {
    expect(situationReglement([]).etat).toBe('aucune')
    expect(situationReglement([facture(100, 0, 'Annulée')]).etat).toBe('annulees')
    expect(situationReglement([facture(100, 100)])).toMatchObject({ etat: 'regle', du: 0, nb: 1 })
    expect(situationReglement([facture(100, 40), facture(50, 50)])).toMatchObject({ etat: 'du', du: 60, nb: 2 })
  })
})
