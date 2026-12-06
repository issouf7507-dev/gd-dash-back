// Contrats d'entretien : saisis ou importés de l'ancien logiciel, rattachés à un chantier quand il existe.
import express, { Router } from 'express'
import { z } from 'zod'
import type { Contrat, Prisma } from '../../generated/prisma/client.ts'
import { NotFoundError } from '../../lib/app-error.ts'
import { defini, erreurEcriture, partielSansDefauts } from '../../lib/crud.ts'
import { isoDate, toDate } from '../../lib/dates.ts'
import { parPaquets } from '../../lib/import-referentiel.ts'
import { Role } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { cle, trouverPersonne } from '../chantiers/import.ts'
import { typeDepuisFamille } from '../clients/routes.ts'
import { lireContrats } from './import.ts'

export const toContratDto = (c: Contrat) => ({
  id: c.id,
  numero: c.numero,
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
})

export const contratsRouter = Router()
contratsRouter.use(requireAuth)

const canWrite = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.ADCI)
const canDelete = requireRole(Role.DIRECTION, Role.ADMIN)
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
})
type Input = z.infer<typeof schema>
const modificationSchema = partielSansDefauts(schema)

const toData = (v: Partial<Input>) => defini({ ...v, dateDemarrage: toDate(v.dateDemarrage) }) satisfies Prisma.ContratUncheckedUpdateInput
const mapError = erreurEcriture('Ce numéro de contrat existe déjà', 'chantierId', 'Client, chantier ou chargé d’affaires introuvable')

async function charger(id: string) {
  const c = await prisma.contrat.findUnique({ where: { id } })
  if (!c) throw new NotFoundError('Contrat introuvable')
  return c
}

contratsRouter.get('/', async (_req, res) => {
  const liste = await prisma.contrat.findMany({ orderBy: { numero: 'desc' } })
  ok(res, liste.map(toContratDto))
})

/** Interventions importées qui citent ces contrats (code contrat) et n'y sont pas encore rattachées */
async function rattacherInterventions(contrats: { id: string; numero: string }[]) {
  for (const c of contrats) await prisma.intervention.updateMany({ where: { contratId: null, contratCode: c.numero.toUpperCase() }, data: { contratId: c.id } })
}

contratsRouter.post('/', canWrite, validate({ body: schema }), async (_req, res) => {
  const c = await prisma.contrat.create({ data: toData(res.locals.body as Input) as Prisma.ContratUncheckedCreateInput }).catch(mapError)
  await rattacherInterventions([c])
  ok(res, toContratDto(c), { status: 201 })
})

contratsRouter.patch('/:id', canWrite, validate({ params: idParams, body: modificationSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  await charger(id)
  const c = await prisma.contrat.update({ where: { id }, data: toData(res.locals.body as Partial<Input>) }).catch(mapError)
  ok(res, toContratDto(c))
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
contratsRouter.post('/import', canWrite, express.raw({ type: () => true, limit: '15mb' }), async (req, res) => {
  const simulation = req.query.simulation === '1'
  const { lignes, erreurs } = lireContrats(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0))
  const [existants, chantiers, clients, personnes] = await Promise.all([
    prisma.contrat.findMany(),
    prisma.chantier.findMany({ select: { id: true, numero: true } }),
    prisma.client.findMany({ select: { id: true, nom: true } }),
    prisma.utilisateur.findMany({ select: { id: true, prenom: true, nom: true } }),
  ])
  const parNumero = new Map(existants.map((c) => [c.numero.toUpperCase(), c]))
  const chantierParCode = new Map(chantiers.map((c) => [c.numero.toUpperCase(), c.id]))
  const clientParCle = new Map(clients.map((c) => [cle(c.nom), c.id]))

  const nouveauxClients = new Map<string, string>()
  for (const l of lignes) if (l.client && !clientParCle.has(cle(l.client)) && !nouveauxClients.has(cle(l.client))) nouveauxClients.set(cle(l.client), l.client)
  const inconnus = new Set<string>()
  const personne = (nom: string | null) => {
    const id = trouverPersonne(nom, personnes)
    if (nom && !id) inconnus.add(nom)
    return id
  }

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
    if (!ex.chantierId && plan.chantierId) data.chantierId = plan.chantierId
    if (!ex.chantierId && l.chantierCode && l.chantierCode !== ex.chantierCode) data.chantierCode = l.chantierCode
    const client = !ex.clientId && l.client ? l.client : null
    if (Object.keys(data).length || client) misesAJour.push({ id: ex.id, plan, data, client })
    else inchanges++
  }

  if (!simulation) {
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
          adresse: l.adresse,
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
