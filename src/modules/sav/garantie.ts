// Alerte « garantie possible » (cahier des charges, section 28, exigence E32) : un dossier SAV, un mail SAV ou une demande
// d'intervention qui concerne un immeuble où GD a fait des travaux encore sous garantie (parfait achèvement, biennale, décennale).
// Rapprochement par immeuble quand il est connu, sinon par adresse normalisée (même clé que les immeubles).
// Simple indication : aucune prise en charge n'est décidée automatiquement.
import { z } from 'zod'
import { today } from '@gd/shared/dates'
import { ajouterMois, DUREES_GARANTIE_DEFAUT, garantiesEnCours, rangGarantie, reunirGaranties, type AlerteGarantie, type DureesGarantie, type TravauxSousGarantie } from '@gd/shared/garanties'
import { cleImmeuble } from '@gd/shared/immeubles'
import { StatutChantier, StatutFacture } from '../../generated/prisma/client.ts'
import { isoDate } from '../../lib/dates.ts'
import { prisma } from '../../lib/prisma.ts'

export const CLE_DUREES_GARANTIE = 'garanties.dureesMois'
const mois = z.number().int().min(1).max(240)
export const dureesSchema = z
  .object({ parfaitAchevement: mois, biennale: mois, decennale: mois })
  .refine((d) => d.parfaitAchevement <= d.biennale && d.biennale <= d.decennale, { message: 'Parfait achèvement ≤ biennale ≤ décennale' })

/** Durées réglées par la Direction (sinon 1 an, 2 ans, 10 ans) */
export async function dureesGarantie(): Promise<DureesGarantie> {
  const r = await prisma.reglage.findUnique({ where: { cle: CLE_DUREES_GARANTIE } })
  const lu = dureesSchema.safeParse(r?.valeur)
  return lu.success ? lu.data : DUREES_GARANTIE_DEFAUT
}

/** Ce qui désigne le lieu concerné : immeuble connu, chantier d'origine, ou adresse saisie / lue dans le mail */
export interface CibleGarantie {
  immeubleId?: string | null
  chantierId?: string | null
  adresse?: string | null
  codePostal?: string | null
}

const dateMax = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b)

export async function alerteGarantie(cible: CibleGarantie, jour = today()): Promise<AlerteGarantie> {
  const durees = await dureesGarantie()
  // Travaux plus anciens que la décennale : hors garantie, inutile de les lire
  const depuis = new Date(`${ajouterMois(jour, -durees.decennale)}T00:00:00Z`)

  // Immeubles visés : celui donné, celui de l'adresse (même clé), celui du chantier d'origine
  const cles = new Set<string>()
  const cleAdresse = cleImmeuble(cible.adresse, cible.codePostal)
  if (cleAdresse) cles.add(cleAdresse)
  const origine = cible.chantierId ? await prisma.chantier.findUnique({ where: { id: cible.chantierId }, select: { id: true, immeubleId: true } }) : null
  const idsDonnes = [cible.immeubleId, origine?.immeubleId].filter((x): x is string => !!x)
  if (!idsDonnes.length && !cles.size && !origine) return { garantiePossible: false, garantie: null, garanties: [], immeubleId: null, travaux: [], durees }
  const immeubles = await prisma.immeuble.findMany({
    where: { OR: [...(idsDonnes.length ? [{ id: { in: idsDonnes } }] : []), ...(cles.size ? [{ cle: { in: [...cles] } }] : [])] },
    select: { id: true, cle: true },
  })
  for (const i of immeubles) cles.add(i.cle)
  const ids = immeubles.map((i) => i.id)
  const memeAdresse = (x: { adresse: string | null; codePostal: string | null }) => {
    const c = cleImmeuble(x.adresse, x.codePostal)
    return !!c && cles.has(c)
  }

  // Chantiers : de l'immeuble, le chantier d'origine, ou sans immeuble mais à la même adresse
  const selChantier = { id: true, numero: true, designation: true, dateFin: true, statut: true, adresse: true, codePostal: true, immeubleId: true } as const
  const actifs = { statut: { not: StatutChantier.ANNULE }, OR: [{ dateFin: null }, { dateFin: { gte: depuis } }] }
  const liens = [...(ids.length ? [{ immeubleId: { in: ids } }] : []), ...(origine ? [{ id: origine.id }] : [])]
  const [lies, sansImmeuble] = await Promise.all([
    liens.length ? prisma.chantier.findMany({ where: { ...actifs, AND: [{ OR: liens }] }, select: selChantier }) : [],
    cles.size ? prisma.chantier.findMany({ where: { ...actifs, immeubleId: null }, select: selChantier }) : [],
  ])
  const chantiers = new Map([...lies, ...sansImmeuble.filter(memeAdresse)].map((c) => [c.id, c]))

  // Factures émises (ni brouillon, ni annulée) : de l'immeuble, des chantiers retenus, ou de travaux à la même adresse
  const selFacture = {
      id: true,
      numero: true,
      situation: true,
      dateFacture: true,
      chantierId: true,
      immeubleId: true,
      chantier: { select: { adresse: true, codePostal: true, immeubleId: true, statut: true } },
      intervention: { select: { adresse: true, codePostal: true, immeubleId: true } },
  } as const
  const emises = { statut: StatutFacture.VALIDEE, dateFacture: { gte: depuis } }
  const idsChantiers = [...chantiers.keys()]
  const [facturesLiees, facturesSansImmeuble] = await Promise.all([
    prisma.facture.findMany({
      where: {
        ...emises,
        OR: [
          ...(ids.length ? [{ immeubleId: { in: ids } }, { chantier: { immeubleId: { in: ids } } }, { intervention: { immeubleId: { in: ids } } }] : []),
          ...(idsChantiers.length ? [{ chantierId: { in: idsChantiers } }] : []),
        ],
      },
      select: selFacture,
    }),
    // Sans immeuble nulle part : rapprochées par l'adresse de leur chantier ou de leur intervention
    cles.size
      ? prisma.facture.findMany({
          where: { ...emises, immeubleId: null, AND: [{ OR: [{ chantierId: null }, { chantier: { immeubleId: null } }] }, { OR: [{ interventionId: null }, { intervention: { immeubleId: null } }] }] },
          select: selFacture,
        })
      : [],
  ])
  const factures = [...new Map([...facturesLiees, ...facturesSansImmeuble].map((f) => [f.id, f])).values()]
  const dansLieu = (f: (typeof factures)[number]) => {
    if (f.chantierId && chantiers.has(f.chantierId)) return true
    if (f.chantier?.statut === StatutChantier.ANNULE) return false
    const immeuble = f.immeubleId ?? f.chantier?.immeubleId ?? f.intervention?.immeubleId ?? null
    if (immeuble) return ids.includes(immeuble)
    return (!!f.chantier && memeAdresse(f.chantier)) || (!!f.intervention && memeAdresse(f.intervention))
  }
  const facturesLieu = factures.filter(dansLieu)

  const travaux: TravauxSousGarantie[] = []
  const derniereFacture = new Map<string, string>()
  for (const f of facturesLieu) if (f.chantierId) derniereFacture.set(f.chantierId, dateMax(derniereFacture.get(f.chantierId) ?? null, isoDate(f.dateFacture))!)

  for (const c of chantiers.values()) {
    // Fin des travaux (date de fin du chantier) ; chantier terminé sans date de fin : sa dernière facture
    const fin = isoDate(c.dateFin)
    const termine = c.statut === StatutChantier.TERMINE || c.statut === StatutChantier.CLOTURE
    const ref = fin && fin <= jour ? { date: fin, origine: 'Fin de chantier' as const } : !fin && termine && derniereFacture.get(c.id) ? { date: derniereFacture.get(c.id)!, origine: 'Dernière facture du chantier' as const } : null
    const g = ref ? garantiesEnCours(ref.date, jour, durees) : []
    if (ref && g.length) travaux.push({ type: 'Chantier', id: c.id, numero: c.numero, libelle: c.designation, dateReference: ref.date, origineDate: ref.origine, garanties: g, ...g.at(-1)! })
  }
  // Factures hors chantier retenu (intervention, chantier non retrouvé) : comptées depuis leur date
  for (const f of facturesLieu) {
    if (f.chantierId && chantiers.has(f.chantierId)) continue
    const date = isoDate(f.dateFacture)
    const g = date ? garantiesEnCours(date, jour, durees) : []
    if (date && g.length) travaux.push({ type: 'Facture', id: f.id, numero: f.numero, libelle: f.situation || null, dateReference: date, origineDate: 'Facture', garanties: g, ...g.at(-1)! })
  }

  travaux.sort((a, b) => b.dateReference.localeCompare(a.dateReference) || a.numero.localeCompare(b.numero))
  // Toutes les garanties en cours (une infiltration en toiture relève de la décennale même si la biennale court encore)
  const garanties = reunirGaranties(travaux.map((t) => t.garanties))
  const garantie = travaux.reduce<TravauxSousGarantie['garantie'] | null>((m, t) => (!m || rangGarantie(t.garantie) > rangGarantie(m) ? t.garantie : m), null)
  // Lien vers la fiche : l'immeuble donné, sinon celui du chantier d'origine, sinon celui de l'adresse
  const immeubleId = [cible.immeubleId, origine?.immeubleId, immeubles.find((i) => i.cle === cleAdresse)?.id].find((x) => x && ids.includes(x)) ?? ids[0] ?? null
  return { garantiePossible: travaux.length > 0, garantie, garanties, immeubleId, travaux, durees }
}
