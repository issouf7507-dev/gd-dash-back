// Reprise des données (Paramètres › Reprise des données) : reconnaître les exports de l'ancien logiciel,
// et importer ceux qui n'ont pas d'import ailleurs (contacts, règlements en cours). Les autres fichiers passent
// par l'import de leur module, avec ?nouveaux=1 : seul ce qui n'existe pas encore est créé.
// ?simulation=1 : renvoie ce qui serait fait, sans rien écrire.
import express, { Router } from 'express'
import { cle as cleImport } from '../chantiers/import.ts'
import { parPaquets } from '../../lib/import-referentiel.ts'
import { Role } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { detecterType, lireContacts, lireReglements } from './lecture.ts'

export const repriseRouter = Router()
repriseRouter.use(requireAuth, requireRole(Role.DIRECTION, Role.ADMIN))

const fichierBrut = express.raw({ type: () => true, limit: '25mb' })
const corps = (req: express.Request) => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0))
const liste = (noms: Iterable<string>, max = 15) => {
  const t = [...noms]
  return `${t.slice(0, max).join(', ')}${t.length > max ? '…' : ''}`
}

/** Ce que contient déjà la base, pour suivre l'avancement de la reprise */
repriseRouter.get('/etat', async (_req, res) => {
  const [clients, contacts, chantiers, devis, interventions, factures, reglements] = await Promise.all([
    prisma.client.count(),
    prisma.contact.count(),
    prisma.chantier.count(),
    prisma.devis.count(),
    prisma.intervention.count(),
    prisma.facture.count(),
    prisma.reglement.count(),
  ])
  ok(res, { clients, contacts, chantiers, devis, interventions, factures, reglements })
})

/** Type de l'export d'après son en-tête (null : non reconnu) */
repriseRouter.post('/detecter', fichierBrut, async (req, res) => {
  ok(res, detecterType(corps(req)))
})

/**
 * Contacts : chaque contact est rattaché au client dont la raison sociale est sa « Société ».
 * Un contact déjà présent chez ce client (même nom) n'est pas recréé ; une société absente des clients
 * (fournisseur, sous-traitant…) est signalée et ignorée.
 */
repriseRouter.post('/contacts', fichierBrut, async (req, res) => {
  const simulation = req.query.simulation === '1'
  const { lignes, erreurs } = lireContacts(corps(req))
  const [clients, existants] = await Promise.all([
    prisma.client.findMany({ select: { id: true, nom: true } }),
    prisma.contact.findMany({ select: { clientId: true, nom: true } }),
  ])
  const clientParCle = new Map(clients.map((c) => [cleImport(c.nom), c]))
  const deja = new Set(existants.map((c) => `${c.clientId}|${cleImport(c.nom)}`))

  const creations: { ligne: number; clientId: string; client: string; nom: string; email: string | null; telPortable: string | null }[] = []
  const absentes = new Map<string, number>()
  let inchanges = 0
  for (const l of lignes) {
    const client = clientParCle.get(cleImport(l.societe))
    if (!client) {
      absentes.set(l.societe, (absentes.get(l.societe) ?? 0) + 1)
      continue
    }
    const k = `${client.id}|${cleImport(l.nom)}`
    if (deja.has(k)) {
      inchanges++
      continue
    }
    deja.add(k)
    creations.push({ ligne: l.ligne, clientId: client.id, client: client.nom, nom: l.nom, email: l.email, telPortable: l.telephone })
  }

  if (!simulation)
    await parPaquets(creations, 200, (paquet) => prisma.contact.createMany({ data: paquet.map(({ ligne: _l, client: _c, ...c }) => c) }))

  const sansClient = [...absentes.values()].reduce((s, n) => s + n, 0)
  const notes = [
    sansClient &&
      `${sansClient} contact(s) de ${absentes.size} société(s) absente(s) des clients (fournisseurs, sous-traitants…) ne sont pas repris : ${liste(absentes.keys())}`,
    'Un contact déjà présent chez son client (même nom) n’est pas recréé.',
  ].filter((n): n is string => !!n)

  ok(res, {
    simulation,
    total: lignes.length + erreurs.length,
    crees: creations.length,
    misAJour: 0,
    inchanges,
    ignores: erreurs.length + sansClient,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes,
    apercu: creations.slice(0, 8).map((c) => ({ ligne: c.ligne, code: null, nom: c.nom, famille: c.client, ville: c.email })),
  })
})

/**
 * Règlements en cours : pour chaque facture déjà importée, la part des « Règlements perçus » qui manque
 * encore dans l'application est ajoutée (une seule fois). Rien n'est modifié ni effacé ; une facture absente
 * est signalée (importez d'abord les factures).
 */
repriseRouter.post('/reglements', fichierBrut, async (req, res) => {
  const simulation = req.query.simulation === '1'
  const { lignes, erreurs } = lireReglements(corps(req))
  const factures = await prisma.facture.findMany({
    where: { numero: { in: lignes.map((l) => l.numero) } },
    select: { id: true, numero: true, reglements: { select: { montant: true } } },
  })
  const parNumero = new Map(factures.map((f) => [f.numero.toUpperCase(), f]))
  const aujourdhui = new Date(new Date().toISOString().slice(0, 10))

  const creations: { ligne: number; factureId: string; numero: string; date: Date; montant: number }[] = []
  const absentes: string[] = []
  let inchanges = 0
  for (const l of lignes) {
    const f = parNumero.get(l.numero)
    if (!f) {
      absentes.push(l.numero)
      continue
    }
    const deja = f.reglements.reduce((s, r) => s + Number(r.montant), 0)
    const manque = Math.round((l.percus - deja) * 100) / 100
    if (manque === 0 || Math.abs(l.percus) <= Math.abs(deja)) {
      inchanges++
      continue
    }
    // Date du règlement inconnue : l'échéance si elle est passée, sinon aujourd'hui
    const date = l.echeance && l.echeance < aujourdhui ? l.echeance : aujourdhui
    creations.push({ ligne: l.ligne, factureId: f.id, numero: f.numero, date, montant: manque })
  }

  if (!simulation)
    await parPaquets(creations, 200, (paquet) => prisma.reglement.createMany({ data: paquet.map(({ factureId, date, montant }) => ({ factureId, date, montant, mode: 'Import' })) }))

  const reste = lignes.reduce((s, l) => s + (l.reste ?? 0), 0)
  const notes = [
    absentes.length && `${absentes.length} facture(s) absente(s) de l’application, importez d’abord les factures : ${liste(absentes)}`,
    `Reste à encaisser selon le fichier : ${reste.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} sur ${lignes.length} facture(s).`,
    'Seule la part des règlements perçus qui manque encore dans l’application est ajoutée ; rien n’est modifié.',
  ].filter((n): n is string => !!n)

  ok(res, {
    simulation,
    total: lignes.length + erreurs.length,
    crees: creations.length,
    misAJour: 0,
    inchanges,
    ignores: erreurs.length + absentes.length,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes,
    apercu: creations.slice(0, 8).map((c) => ({
      ligne: c.ligne,
      code: c.numero,
      nom: c.montant.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      famille: 'Import',
      ville: c.date.toISOString().slice(0, 10),
    })),
  })
})
