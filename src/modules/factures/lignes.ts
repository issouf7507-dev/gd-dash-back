// Lignes de facture et TVA taux par taux (cahier des charges, sections 17 et 22, exigence E11).
// Les lignes sont facultatives : une facture sans ligne garde ses montants saisis ou importés. Dès qu'elle a des lignes,
// son HT et son TTC en sont calculés (une ligne de TVA par taux). Les lignes ne se modifient que sur un brouillon.
// Situation de chantier : avancement par ligne (% cumulé, % déjà facturé), repris de la situation précédente du chantier.
import { Router } from 'express'
import { z } from 'zod'
import { erreurLigne, estSituationChantier, montantLigne, TAUX_TVA_DEFAUT, totauxLignes } from '@gd/shared/lignes-facture'
import { NotFoundError, ValidationError } from '../../lib/app-error.ts'
import { dansPerimetre } from '../../lib/perimetre.ts'
import { Role } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { canWrite, charger, toFactureDto } from './routes.ts'

export const lignesFactureRouter = Router()
lignesFactureRouter.use(requireAuth)

const idParams = z.object({ id: z.string().min(1) })

// ─── Réglage : taux de TVA d'une nouvelle ligne ──────────────

/** Taux de TVA proposé pour une nouvelle ligne (table Reglage, réglé par la Direction) */
export const REGLAGE_TAUX_DEFAUT = 'factures.tauxTvaDefaut'
const tauxSchema = z.number().min(0).max(100)

async function tauxDefaut(): Promise<number> {
  const r = await prisma.reglage.findUnique({ where: { cle: REGLAGE_TAUX_DEFAUT } })
  const lu = tauxSchema.safeParse(r?.valeur)
  return lu.success ? lu.data : TAUX_TVA_DEFAUT
}

lignesFactureRouter.get('/lignes/reglages', async (_req, res) => {
  ok(res, { [REGLAGE_TAUX_DEFAUT]: await tauxDefaut() })
})

const reglagesSchema = z.object({ [REGLAGE_TAUX_DEFAUT]: tauxSchema.optional() }).strict()
lignesFactureRouter.patch('/lignes/reglages', requireRole(Role.DIRECTION, Role.ADMIN), validate({ body: reglagesSchema }), async (_req, res) => {
  const valeur = (res.locals.body as Record<string, number | undefined>)[REGLAGE_TAUX_DEFAUT]
  if (valeur !== undefined) {
    await prisma.reglage.upsert({ where: { cle: REGLAGE_TAUX_DEFAUT }, create: { cle: REGLAGE_TAUX_DEFAUT, valeur }, update: { valeur } })
    await prisma.auditLog.create({ data: { userId: res.locals.user!.id, action: 'UPDATE', entite: 'reglage', entiteId: REGLAGE_TAUX_DEFAUT, changements: { valeur } } })
  }
  ok(res, { [REGLAGE_TAUX_DEFAUT]: await tauxDefaut() })
})

// ─── Saisie des lignes ───────────────────────────────────────

const pct = z.number().min(0).max(100).nullable().default(null)
const ligneSchema = z.object({
  designation: z.string().trim().min(1, 'La désignation est obligatoire').max(500),
  quantite: z.number().min(-9_999_999).max(9_999_999),
  unite: z.string().trim().max(20).nullable().default(null),
  prixUnitaireHT: z.number().min(-9_999_999_999).max(9_999_999_999),
  tauxTVA: z.number().min(0).max(100),
  pctCumule: pct,
  pctPrecedent: pct,
})
const lignesSchema = z.object({ lignes: z.array(ligneSchema).max(500) })

/**
 * Remplace toutes les lignes d'un brouillon (liste vide : la facture redevient à montants saisis, inchangés).
 * Avec des lignes, le HT et le TTC de la facture sont recalculés : TVA arrondie taux par taux.
 */
lignesFactureRouter.put('/:id/lignes', canWrite, validate({ params: idParams, body: lignesSchema }), async (_req, res) => {
  const id = res.locals.params.id as string
  const facture = await charger(id)
  if (facture.statut !== 'A_VALIDER') throw new ValidationError(null, 'Facture validée : ses lignes ne se modifient plus (faire un avoir)')
  const { lignes } = res.locals.body as z.infer<typeof lignesSchema>
  const erreurs = Object.fromEntries(
    lignes.flatMap((l, i) => {
      const e = erreurLigne({ ...l, unite: l.unite || null })
      return e ? [[`lignes.${i}`, [e]]] : []
    }),
  )
  if (Object.keys(erreurs).length) throw new ValidationError({ body: { fieldErrors: erreurs } }, `Ligne ${Number(Object.keys(erreurs)[0].split('.')[1]) + 1} : ${Object.values(erreurs)[0][0]}`)
  const data = lignes.map((l, ordre) => {
    // Le % déjà facturé n'a de sens qu'avec un % cumulé
    const saisie = { ...l, unite: l.unite || null, pctPrecedent: l.pctCumule === null ? null : (l.pctPrecedent ?? 0) }
    return { ...saisie, factureId: id, ordre, montantHT: montantLigne(saisie) }
  })
  const totaux = totauxLignes(data)
  await prisma.$transaction([
    prisma.ligneFacture.deleteMany({ where: { factureId: id } }),
    ...(data.length
      ? [prisma.ligneFacture.createMany({ data }), prisma.facture.update({ where: { id }, data: { montantHT: totaux.montantHT, montantTTC: totaux.montantTTC } })]
      : []),
  ])
  ok(res, toFactureDto(await charger(id)))
})

/**
 * Situation de chantier : lignes de la situation précédente du même chantier (la plus récente, non annulée, avec
 * avancement), proposées pour la situation en cours : % déjà facturé = % cumulé précédent. Rien n'est enregistré.
 */
lignesFactureRouter.get('/:id/lignes/precedentes', validate({ params: idParams }), async (_req, res) => {
  const f = await prisma.facture.findFirst({ where: { id: res.locals.params.id as string, ...dansPerimetre(res.locals.user, 'factures') } })
  if (!f) throw new NotFoundError('Facture introuvable')
  if (!estSituationChantier(f)) return ok(res, null)
  const precedente = await prisma.facture.findFirst({
    where: {
      chantierId: f.chantierId,
      id: { not: f.id },
      statut: { not: 'ANNULEE' },
      dateFacture: { lte: f.dateFacture },
      lignes: { some: { pctCumule: { not: null } } },
    },
    orderBy: [{ dateFacture: 'desc' }, { createdAt: 'desc' }],
    include: { lignes: { orderBy: { ordre: 'asc' } } },
  })
  if (!precedente) return ok(res, null)
  ok(res, {
    factureId: precedente.id,
    numero: precedente.numero,
    situation: precedente.situation,
    lignes: precedente.lignes.map((l) => {
      const cumul = l.pctCumule === null ? null : Number(l.pctCumule)
      const saisie = {
        designation: l.designation,
        quantite: Number(l.quantite),
        unite: l.unite,
        prixUnitaireHT: Number(l.prixUnitaireHT),
        tauxTVA: Number(l.tauxTVA),
        pctPrecedent: cumul ?? 0,
        pctCumule: cumul ?? 0,
      }
      return { ...saisie, montantHT: montantLigne(saisie) }
    }),
  })
})
