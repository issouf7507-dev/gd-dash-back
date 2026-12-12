// Contrat d'entretien → une intervention par passage prévu, créée à l'enregistrement du contrat.
// L'intervention garde le n° du passage (passageContrat) : jamais deux interventions pour le même passage.
import { Categorie, OrigineIntervention, Planification, TypeIntervention, ValidationIntervention } from '../../generated/prisma/client.ts'
import { prisma } from '../../lib/prisma.ts'

/** Durée type d'un entretien (heures), comme à la création d'une intervention « Entretien » */
const DUREE_ENTRETIEN = 2

/** Catégorie de l'intervention d'après le métier du contrat (Entretien, sans précision : Couverture) */
export function categorieDuMetier(metier: string | null): Categorie {
  const m = (metier ?? '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
  if (m.includes('plomb') || m.includes('chauff')) return Categorie.PLOMBERIE
  if (m.includes('etanch')) return Categorie.ETANCHEITE
  if (m.includes('raval') || m.includes('peint')) return Categorie.RAVALEMENT_PEINTURE
  return Categorie.COUVERTURE
}

/** Prochains numéros d'intervention de l'année (INT26-0001…), après le plus grand déjà pris */
async function numerosSuivants(n: number) {
  const yy = String(new Date().getFullYear()).slice(2)
  const re = new RegExp(`^INT${yy}-(\\d+)$`)
  const pris = await prisma.intervention.findMany({ where: { numero: { startsWith: `INT${yy}-` } }, select: { numero: true } })
  const max = pris.reduce((m, { numero }) => {
    const r = re.exec(numero.trim())
    return r ? Math.max(m, Number(r[1])) : m
  }, 0)
  return Array.from({ length: n }, (_, i) => `INT${yy}-${String(max + 1 + i).padStart(4, '0')}`)
}

const prix = (n: number) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(n)

export interface BilanInterventions {
  creees: number
  /** Dates reportées sur des interventions pas encore affectées */
  misesAJour: number
  /** Raison pour laquelle rien n'a pu être créé (pas de client) */
  sansClient: boolean
}

/**
 * Crée l'intervention de chaque passage du contrat qui n'en a pas encore ; reporte la date prévue d'un passage
 * sur son intervention tant qu'elle n'est ni affectée à un technicien ni confirmée (« En attente » / « À planifier »).
 */
export async function interventionsDuContrat(contratId: string): Promise<BilanInterventions> {
  const c = await prisma.contrat.findUnique({
    where: { id: contratId },
    include: { passages: { orderBy: { ordre: 'asc' } }, chantier: { select: { adresse: true, codePostal: true, ville: true } } },
  })
  const bilan: BilanInterventions = { creees: 0, misesAJour: 0, sansClient: false }
  if (!c || c.passages.length === 0 || /r[ée]sili|brouillon|annul/i.test(c.etat)) return bilan
  const existantes = await prisma.intervention.findMany({
    where: { contratId, passageContrat: { not: null } },
    select: { id: true, passageContrat: true, datePassage: true, technicienId: true, planification: true },
  })
  const parPassage = new Map(existantes.map((i) => [i.passageContrat!, i]))

  // Dates changées sur le contrat : l'intervention suit tant que personne ne l'a prise en main
  for (const p of c.passages) {
    const i = parPassage.get(p.ordre)
    if (!i || i.technicienId || (i.planification !== Planification.EN_ATTENTE && i.planification !== Planification.A_PLANIFIER)) continue
    if ((i.datePassage?.getTime() ?? null) === (p.datePrevue?.getTime() ?? null)) continue
    await prisma.intervention.update({
      where: { id: i.id },
      data: { datePassage: p.datePrevue, planification: p.datePrevue ? Planification.EN_ATTENTE : Planification.A_PLANIFIER },
    })
    bilan.misesAJour++
  }

  const aCreer = c.passages.filter((p) => !parPassage.has(p.ordre))
  if (aCreer.length === 0) return bilan
  // Le client est obligatoire sur une intervention
  if (!c.clientId) return { ...bilan, sansClient: true }
  const numeros = await numerosSuivants(aCreer.length)
  const adresse = c.adresse?.trim() || c.chantier?.adresse || 'À compléter'
  for (const [k, p] of aCreer.entries()) {
    await prisma.intervention.create({
      data: {
        numero: numeros[k],
        clientId: c.clientId,
        adresse,
        codePostal: c.adresse?.trim() ? null : (c.chantier?.codePostal ?? null),
        ville: c.adresse?.trim() ? null : (c.chantier?.ville ?? null),
        categorie: categorieDuMetier(c.metier),
        typeIntervention: TypeIntervention.ENTRETIEN,
        origine: OrigineIntervention.CONTRAT,
        heuresPrevues: DUREE_ENTRETIEN,
        // Date prévue au contrat, technicien à affecter ; sans date : à planifier
        datePassage: p.datePrevue,
        planification: p.datePrevue ? Planification.EN_ATTENTE : Planification.A_PLANIFIER,
        // Prévue au contrat signé : pas de validation à part (une affectation par un non-valideur la redemandera)
        validation: ValidationIntervention.VALIDEE,
        valideLe: new Date(),
        descriptif: `Passage ${p.ordre}/${c.passages.length} du contrat d’entretien ${c.numero}${p.montantHT != null ? ` · prix HT ${prix(Number(p.montantHT))}` : ''}`,
        contratId: c.id,
        contratCode: c.numero,
        passageContrat: p.ordre,
        commentaires: '',
      },
    })
    bilan.creees++
  }
  return bilan
}
