// Chargé d'affaires et conducteur de travaux désignés sur un devis : prévenus dans l'application (cloche) et par email.
// Seulement les personnes nouvellement désignées, jamais l'auteur de la modification lui-même.
import { env } from '../../config/env.ts'
import { envoyerMail } from '../../lib/envoi-mail.ts'
import { categorie as categorieLabel } from '../../lib/labels.ts'
import { logger } from '../../lib/logger.ts'
import { prisma } from '../../lib/prisma.ts'
import { notifier } from '../notifications/routes.ts'
import { htmlDevisConfie, objetDevisConfie, texteDevisConfie } from './mail-affectation.ts'

type DevisAffecte = {
  id: string
  numero: string
  chargeAffairesId: string | null
  conducteurId: string | null
  interventionOrigineId: string | null
}
type Auteur = { id: string; prenom: string; nom: string }

/** « lundi 14 décembre 2026, 08:00 – 10:00 » */
export function libellePassage(date: Date | null, debut: string | null, fin: string | null) {
  if (!date) return null
  const jour = date.toLocaleDateString('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const plage = debut && fin ? `${debut} – ${fin}` : debut ? `à partir de ${debut}` : fin ? `jusqu’à ${fin}` : null
  return plage ? `${jour}, ${plage}` : jour
}

/**
 * Prévient les personnes nouvellement désignées sur le devis (`avant` : désignations précédentes, rien à la création).
 * Un échec (notification ou email) est seulement noté : il ne fait jamais échouer l'enregistrement du devis.
 */
export async function prevenirAffectesDevis(d: DevisAffecte, par: Auteur, avant: { chargeAffairesId: string | null; conducteurId: string | null } | null = null) {
  const roles = new Map<string, string[]>()
  const ajouter = (id: string | null, ancien: string | null | undefined, role: string) => {
    if (!id || id === ancien || id === par.id) return
    roles.set(id, [...(roles.get(id) ?? []), role])
  }
  ajouter(d.chargeAffairesId, avant?.chargeAffairesId, 'chargé d’affaires')
  ajouter(d.conducteurId, avant?.conducteurId, 'conducteur de travaux')
  if (!roles.size) return

  const auteur = `${par.prenom} ${par.nom}`.trim()
  const interv = d.interventionOrigineId ? await prisma.intervention.findUnique({ where: { id: d.interventionOrigineId }, select: { numero: true } }) : null
  for (const [utilisateurId, r] of roles) {
    const role = r.join(' et ')
    await notifier({
      utilisateurId,
      type: 'devis-confie',
      titre: `Devis ${d.numero} : vous êtes ${role}`,
      texte: interv ? `Devis demandé à la suite de l’intervention ${interv.numero}` : `${auteur} vous a désigné ${role} sur ce devis`,
      lien: `/devis/${d.id}`,
      par: auteur,
    })
  }
  // Emails en arrière-plan : l'enregistrement n'attend pas la messagerie
  void envoyerMails(d.id, roles, auteur).catch((err: unknown) => logger.warn({ err, devisId: d.id }, 'Email « devis confié » non envoyé'))
}

async function envoyerMails(devisId: string, roles: Map<string, string[]>, par: string) {
  const mode = env.AFFECTATIONS_ENVOI ?? env.ENVOI_MAIL
  if (mode === 'off') return
  const devis = await prisma.devis.findUniqueOrThrow({ where: { id: devisId }, include: { client: { select: { nom: true } } } })
  const personnes = await prisma.utilisateur.findMany({
    where: { id: { in: [...roles.keys()] }, actif: true },
    select: { id: true, prenom: true, email: true, emailSecondaire: true },
  })
  for (const p of personnes) {
    const donnees = {
      prenom: p.prenom,
      par,
      roles: roles.get(p.id)!,
      numero: devis.numero,
      client: devis.client?.nom ?? null,
      adresse: [devis.adresse, [devis.codePostal, devis.ville].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      categorie: categorieLabel.label(devis.categorie),
      descriptif: devis.descriptif ?? '',
      passage: libellePassage(devis.datePassage, devis.heureDebut, devis.heureFin),
      lien: `${env.APP_URL}/devis/${devis.id}`,
    }
    // Aux deux adresses de la personne (pro et, si elle en a une, la seconde)
    const a = [p.email, p.emailSecondaire].filter((e): e is string => !!e)
    try {
      await envoyerMail({ a, objet: objetDevisConfie(donnees), corps: texteDevisConfie(donnees), html: htmlDevisConfie(donnees) }, mode)
    } catch (err) {
      logger.warn({ err, devisId, utilisateurId: p.id }, 'Email « devis confié » non envoyé')
    }
  }
}
