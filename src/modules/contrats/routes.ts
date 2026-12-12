// Contrats d'entretien : saisis ou importés de l'ancien logiciel, rattachés à un chantier quand il existe.
import { avecCorrespondance, contexteImport } from '../../lib/correspondance.ts'
import { interventionsDuContrat } from './interventions.ts'
import { dansPerimetre } from '../../lib/perimetre.ts'
import express, { Router } from 'express'
import { z } from 'zod'
import { Planification, type Contrat, type ContratPassage, type Prisma } from '../../generated/prisma/client.ts'
import { NotFoundError } from '../../lib/app-error.ts'
import { defini, erreurEcriture, partielSansDefauts } from '../../lib/crud.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { parPaquets } from '../../lib/import-referentiel.ts'
import { Role } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole, requireDroit } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { cle } from '../chantiers/import.ts'
import { typeDepuisFamille } from '../clients/routes.ts'
import { lireContrats } from './import.ts'
import { resolveurPersonnes } from '../../lib/correspondances.ts'

type ContratComplet = Contrat & { passages: ContratPassage[] }
const avecPassages = { passages: { orderBy: { ordre: 'asc' } } } satisfies Prisma.ContratInclude

const plusRecente = (...d: (Date | null | undefined)[]) =>
  d.filter((x): x is Date => !!x).reduce<Date | null>((a, b) => (!a || b > a ? b : a), null)

/** `derniereIntervention` : date de la dernière intervention passée du contrat (non annulée) */
export const toContratDto = (c: ContratComplet, derniereIntervention: Date | null = null) => ({
  id: c.id,
  numero: c.numero,
  immeubleId: c.immeubleId,
  etat: c.etat,
  adresse: c.adresse,
  dateDemarrage: isoDate(c.dateDemarrage),
  clientId: c.clientId,
  chargeAffairesId: c.chargeAffairesId,
  metier: c.metier,
  reference: c.reference,
  chantierId: c.chantierId,
  /** Code chantier lu à l'import : chantier à créer tant que chantierId est vide */
  chantierCode: c.chantierCode,
  commentaires: c.commentaires,
  creeParOrigine: c.creeParOrigine,
  creeLeOrigine: isoDate(c.creeLeOrigine),
  nombrePassages: c.nombrePassages,
  dureeMois: c.dureeMois,
  dateDernierPassage: isoDate(c.dateDernierPassage),
  /** Dernier passage connu : la date saisie, ou la dernière intervention passée du contrat si elle est plus récente */
  dernierPassage: isoDate(plusRecente(c.dateDernierPassage, derniereIntervention)),
  devisId: c.devisId,
  passages: c.passages.map((p) => ({ datePrevue: isoDate(p.datePrevue), montantHT: p.montantHT == null ? null : Number(p.montantHT) })),
  /** Montant du contrat : somme des prix des passages (null si aucun prix) */
  montantHT: c.passages.some((p) => p.montantHT != null) ? Math.round(c.passages.reduce((s, p) => s + Number(p.montantHT ?? 0), 0) * 100) / 100 : null,
})

/** Dernière intervention passée (non annulée) de chaque contrat */
async function dernieresInterventions(contratIds?: string[]) {
  const lignes = await prisma.intervention.groupBy({
    by: ['contratId'],
    where: {
      contratId: contratIds ? { in: contratIds } : { not: null },
      datePassage: { lte: new Date() },
      planification: { not: Planification.ANNULE },
    },
    _max: { datePassage: true },
  })
  return new Map(lignes.map((l) => [l.contratId, l._max.datePassage]))
}

async function dto(id: string) {
  const c = await prisma.contrat.findUniqueOrThrow({ where: { id }, include: avecPassages })
  return toContratDto(c, (await dernieresInterventions([id])).get(id) ?? null)
}

export const contratsRouter = Router()
contratsRouter.use(requireAuth)

const canWrite = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.ADCI)
// Suppression définitive : habilitation « suppression » (Direction et Admin par défaut)
const canDelete = requireDroit('suppression')
const idParams = z.object({ id: z.string().min(1) })
const texte = (max: number) => z.string().trim().max(max).nullable().transform((s) => s || null)

const schema = z.object({
  numero: z.string().trim().min(1, 'Le numéro est obligatoire').max(50),
  etat: z.string().trim().min(1).max(50).default('Accepté'),
  adresse: texte(500).default(null),
  dateDemarrage: z.iso.date().nullable().default(null),
  clientId: z.string().min(1).nullable().default(null),
  chargeAffairesId: z.string().min(1).nullable().default(null),
  metier: texte(100).default(null),
  reference: texte(500).default(null),
  chantierId: z.string().min(1).nullable().default(null),
  commentaires: texte(10_000).default(null),
  nombrePassages: z.number().int().min(0).max(366).nullable().default(null),
  dureeMois: z.number().int().min(1).max(240).nullable().default(null),
  dateDernierPassage: z.iso.date().nullable().default(null),
  devisId: z.string().min(1).nullable().default(null),
  /** Passages prévus, dans l'ordre : remplacent les précédents */
  passages: z
    .array(z.object({ datePrevue: z.iso.date().nullable(), montantHT: z.number().min(0).max(10_000_000).nullable() }))
    .max(366)
    .default([]),
})
type Input = z.infer<typeof schema>
const modificationSchema = partielSansDefauts(schema)

const toData = ({ passages: _passages, ...v }: Partial<Input>) =>
  defini({ ...v, dateDemarrage: toDate(v.dateDemarrage), dateDernierPassage: toDate(v.dateDernierPassage) }) satisfies Prisma.ContratUncheckedUpdateInput

/** Adresse complète d'un chantier (« 16 rue Daval, 75011 PARIS »), reprise par le contrat qui lui est rattaché */
const adresseChantier = (c: { adresse: string; codePostal: string | null; ville: string | null }) => {
  const suite = [c.codePostal, c.ville].filter(Boolean).join(' ')
  return (!suite || (c.codePostal && c.adresse.includes(c.codePostal)) ? c.adresse : `${c.adresse}, ${suite}`).slice(0, 500) || null
}
async function adresseDuChantier(chantierId: string | null | undefined) {
  if (!chantierId) return undefined
  const c = await prisma.chantier.findUnique({ where: { id: chantierId }, select: { adresse: true, codePostal: true, ville: true } })
  return c ? adresseChantier(c) : undefined
}

/** Remplace les passages prévus du contrat */
const ecrirePassages = (db: Prisma.TransactionClient, contratId: string, passages: Input['passages']) =>
  db.contratPassage.deleteMany({ where: { contratId } }).then(() =>
    db.contratPassage.createMany({ data: passages.map((p, i) => ({ contratId, ordre: i + 1, datePrevue: toDate(p.datePrevue), montantHT: p.montantHT })) }),
  )
const mapError = erreurEcriture('Ce numéro de contrat existe déjà', 'chantierId', 'Client, chantier, devis ou chargé d’affaires introuvable')

async function charger(id: string) {
  const c = await prisma.contrat.findUnique({ where: { id } })
  if (!c) throw new NotFoundError('Contrat introuvable')
  return c
}

contratsRouter.get('/', async (_req, res) => {
  const [liste, dernieres] = await Promise.all([prisma.contrat.findMany({ where: dansPerimetre(res.locals.user, 'contrats'), orderBy: { numero: 'desc' }, include: avecPassages }), dernieresInterventions()])
  ok(res, liste.map((c) => toContratDto(c, dernieres.get(c.id) ?? null)))
})

// Fiche d'un contrat (même périmètre que la liste)
contratsRouter.get('/:id', validate({ params: idParams }), async (_req, res) => {
  const id = res.locals.params.id as string
  if (!(await prisma.contrat.count({ where: { id, ...dansPerimetre(res.locals.user, 'contrats') } }))) throw new NotFoundError('Contrat introuvable')
  ok(res, await dto(id))
})

/** Interventions importées qui citent ces contrats (code contrat) et n'y sont pas encore rattachées */
async function rattacherInterventions(contrats: { id: string; numero: string }[]) {
  for (const c of contrats) await prisma.intervention.updateMany({ where: { contratId: null, contratCode: c.numero.toUpperCase() }, data: { contratId: c.id } })
}

contratsRouter.post('/', canWrite, validate({ body: schema }), async (_req, res) => {
  const v = res.locals.body as Input
  // Rattaché à un chantier : l'adresse du chantier, sauf adresse saisie
  if (v.chantierId && !v.adresse) v.adresse = (await adresseDuChantier(v.chantierId)) ?? null
  const c = await prisma
    .$transaction(async (db) => {
      const c = await db.contrat.create({ data: toData(v) as Prisma.ContratUncheckedCreateInput })
      await ecrirePassages(db, c.id, v.passages)
      return c
    })
    .catch(mapError)
  await rattacherInterventions([c])
  // Une intervention par passage prévu
  const interventions = await interventionsDuContrat(c.id)
  ok(res, { ...(await dto(c.id)), interventions }, { status: 201 })
})

contratsRouter.patch('/:id', canWrite, validate({ params: idParams, body: modificationSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const actuel = await charger(id)
  const v = res.locals.body as Partial<Input>
  // Rattaché à un autre chantier sans adresse envoyée : l'adresse du chantier
  if (v.chantierId && v.chantierId !== actuel.chantierId && v.adresse === undefined) v.adresse = (await adresseDuChantier(v.chantierId)) ?? actuel.adresse
  await prisma
    .$transaction(async (db) => {
      await db.contrat.update({ where: { id }, data: toData(v) })
      if (v.passages) await ecrirePassages(db, id, v.passages)
    })
    .catch(mapError)
  // Passages ajoutés ou redatés : leurs interventions
  const interventions = await interventionsDuContrat(id)
  ok(res, { ...(await dto(id)), interventions })
})

const idsSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) })
contratsRouter.post('/supprimer', canDelete, validate({ body: idsSchema }), async (_req, res) => {
  const { count } = await prisma.contrat.deleteMany({ where: { id: { in: (res.locals.body as z.infer<typeof idsSchema>).ids } } })
  ok(res, { count })
})

/**
 * Import du fichier Excel des contrats de l'ancien logiciel (fichier brut dans le corps) ; ?simulation=1 : sans rien écrire.
 * Contrats nouveaux : créés, rattachés à leur chantier s'il existe (même numéro), sinon gardés avec le code chantier.
 * Contrats déjà présents (même numéro) : seulement complétés (une cellule vide n'efface rien), et rattachés
 * au chantier s'il existe désormais. Aucun chantier n'est créé ; les clients absents le sont.
 */
contratsRouter.post('/import', canWrite, express.raw({ type: () => true, limit: '15mb' }), avecCorrespondance('contrats'), async (req, res) => {
  const simulation = req.query.simulation === '1'
  const { lignes, erreurs, colonnes } = lireContrats(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), contexteImport(res).correspondance)
  contexteImport(res).colonnes = colonnes
  const [existants, chantiers, clients] = await Promise.all([
    prisma.contrat.findMany(),
    prisma.chantier.findMany({ select: { id: true, numero: true, adresse: true, codePostal: true, ville: true } }),
    prisma.client.findMany({ select: { id: true, nom: true } }),
  ])
  const parNumero = new Map(existants.map((c) => [c.numero.toUpperCase(), c]))
  const chantierParCode = new Map(chantiers.map((c) => [c.numero.toUpperCase(), c.id]))
  const adresseParChantier = new Map(chantiers.map((c) => [c.id, adresseChantier(c)]))
  const clientParCle = new Map(clients.map((c) => [cle(c.nom), c.id]))

  const nouveauxClients = new Map<string, string>()
  for (const l of lignes) if (l.client && !clientParCle.has(cle(l.client)) && !nouveauxClients.has(cle(l.client))) nouveauxClients.set(cle(l.client), l.client)
  const { personne, inconnus, enregistrer } = await resolveurPersonnes()

  type Plan = { ligne: (typeof lignes)[number]; chargeAffairesId: string | null; chantierId: string | null }
  const creations: Plan[] = []
  const misesAJour: { id: string; plan: Plan; data: Prisma.ContratUncheckedUpdateInput; client: string | null }[] = []
  let inchanges = 0
  for (const l of lignes) {
    const plan = { ligne: l, chargeAffairesId: personne(l.chargeAffaires), chantierId: (l.chantierCode && chantierParCode.get(l.chantierCode)) || null }
    const ex = parNumero.get(l.numero)
    if (!ex) {
      creations.push(plan)
      continue
    }
    const memeJour = (a: Date | null, b: Date | null) => a?.getTime() === b?.getTime()
    const data: Prisma.ContratUncheckedUpdateInput = {}
    if (l.etat !== ex.etat) data.etat = l.etat
    if (l.adresse && l.adresse !== ex.adresse) data.adresse = l.adresse
    if (l.dateDemarrage && !memeJour(l.dateDemarrage, ex.dateDemarrage)) data.dateDemarrage = l.dateDemarrage
    if (plan.chargeAffairesId && plan.chargeAffairesId !== ex.chargeAffairesId) data.chargeAffairesId = plan.chargeAffairesId
    if (l.metier && l.metier !== ex.metier) data.metier = l.metier
    if (l.reference && l.reference !== ex.reference) data.reference = l.reference
    if (!ex.chantierId && plan.chantierId) {
      data.chantierId = plan.chantierId
      // Rattaché au chantier par l'import : son adresse si le contrat n'en a pas
      if (!ex.adresse && !l.adresse) data.adresse = adresseParChantier.get(plan.chantierId) ?? null
    }
    if (!ex.chantierId && l.chantierCode && l.chantierCode !== ex.chantierCode) data.chantierCode = l.chantierCode
    const client = !ex.clientId && l.client ? l.client : null
    if (Object.keys(data).length || client) misesAJour.push({ id: ex.id, plan, data, client })
    else inchanges++
  }

  if (!simulation) {
    await enregistrer()
    if (nouveauxClients.size) {
      await prisma.client.createMany({ data: [...nouveauxClients.values()].map((nom) => ({ nom, type: typeDepuisFamille(null) })), skipDuplicates: true })
      for (const c of await prisma.client.findMany({ where: { nom: { in: [...nouveauxClients.values()] } }, select: { id: true, nom: true } }))
        clientParCle.set(cle(c.nom), c.id)
    }
    const clientId = (nom: string | null) => (nom && clientParCle.get(cle(nom))) || null
    await parPaquets(creations, 200, (paquet) =>
      prisma.contrat.createMany({
        data: paquet.map(({ ligne: l, chargeAffairesId, chantierId }) => ({
          numero: l.numero,
          etat: l.etat,
          adresse: l.adresse ?? (chantierId && adresseParChantier.get(chantierId)) ?? null,
          dateDemarrage: l.dateDemarrage,
          clientId: clientId(l.client),
          chargeAffairesId,
          metier: l.metier,
          reference: l.reference,
          chantierId,
          chantierCode: l.chantierCode,
          creeParOrigine: l.createur,
          creeLeOrigine: l.creeLe,
        })),
      }),
    ).catch(mapError)
    await parPaquets(misesAJour, 100, (paquet) =>
      prisma.$transaction(paquet.map((m) => prisma.contrat.update({ where: { id: m.id }, data: { ...m.data, ...(m.client && { clientId: clientId(m.client) }) } }))),
    )
    if (creations.length) await rattacherInterventions(await prisma.contrat.findMany({ where: { numero: { in: creations.map((p) => p.ligne.numero) } }, select: { id: true, numero: true } }))
  }

  const sansChantier = creations.filter((p) => !p.chantierId)
  const codesACreer = new Set(sansChantier.map((p) => p.ligne.chantierCode).filter((c): c is string => !!c))
  const sansClient = creations.filter((p) => !p.ligne.client).length
  const sansSite = creations.filter((p) => !p.ligne.adresse).length
  const fait = simulation ? 'seront' : 'ont été'
  const notes = [
    nouveauxClients.size && `${nouveauxClients.size} client(s) absent(s) de la base ${simulation ? 'seront créés' : 'ont été créés'} : ${[...nouveauxClients.values()].slice(0, 15).join(', ')}${nouveauxClients.size > 15 ? '…' : ''}`,
    creations.length - sansChantier.length && `${creations.length - sansChantier.length} contrat(s) ${fait} rattachés à leur chantier.`,
    codesACreer.size &&
      `${sansChantier.length} contrat(s) citent ${codesACreer.size} chantier(s) absent(s) de l’application (${[...codesACreer].join(', ')}) : aucun chantier n’est créé, chaque contrat propose « Créer le chantier » (prérempli).`,
    sansClient && `${sansClient} contrat(s) sans client dans le fichier : à compléter sur leur fiche.`,
    sansSite && `${sansSite} contrat(s) sans adresse de site dans le fichier : à compléter sur leur fiche.`,
    inconnus.size && `Chargés d’affaires non retrouvés parmi les utilisateurs (laissés vides) : ${[...inconnus].join(', ')}`,
  ].filter((n): n is string => !!n)

  ok(res, {
    simulation,
    total: lignes.length + erreurs.length,
    crees: creations.length,
    misAJour: misesAJour.length,
    inchanges,
    ignores: erreurs.length,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes,
    apercu: creations.slice(0, 8).map(({ ligne: l }) => ({ ligne: l.ligne, code: l.numero, nom: l.adresse ?? '—', famille: l.chantierCode, ville: l.client })),
  })
})
