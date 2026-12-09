// Personnes prévenues sur un devis, dans l'application (cloche) et par email :
// - chargé d'affaires et conducteur de travaux nouvellement désignés (jamais l'auteur de la modification lui-même) ;
// - personnes choisies dans le panneau « Suivi » (même l'auteur, s'il se choisit).
import { env } from '../../config/env.ts'
import { envoyerMail } from '../../lib/envoi-mail.ts'
import { categorie as categorieLabel } from '../../lib/labels.ts'
import { logger } from '../../lib/logger.ts'
import { prisma } from '../../lib/prisma.ts'
import { notifier } from '../notifications/routes.ts'
import { htmlDevisConfie, texteDevisConfie } from './mail-affectation.ts'

type DevisAffecte = {
  id: string
  numero: string
  chargeAffairesId: string | null
  conducteurId: string | null
  interventionOrigineId: string | null
}
type Auteur = { id: string; prenom: string; nom: string }
/** Ce que reçoit une personne : titre de la notification, objet et textes du mail */
type Message = { titre: string; texte: string; objet: string; grosTitre: string; phrase: string; message?: string | null }

const nomDe = (u: Auteur) => `${u.prenom} ${u.nom}`.trim()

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

  const auteur = nomDe(par)
  const interv = d.interventionOrigineId ? await prisma.intervention.findUnique({ where: { id: d.interventionOrigineId }, select: { numero: true } }) : null
  const messages = new Map<string, Message>()
  for (const [id, r] of roles) {
    const role = r.join(' et ')
    messages.set(id, {
      titre: `Devis ${d.numero} : vous êtes ${role}`,
      texte: interv ? `Devis demandé à la suite de l’intervention ${interv.numero}` : `${auteur} vous a désigné ${role} sur ce devis`,
      objet: `Devis ${d.numero} : vous êtes ${role}`,
      grosTitre: 'Un devis vous est confié',
      phrase: `${auteur} vous a désigné ${role} sur le devis ${d.numero}.`,
    })
  }
  await prevenir(d, 'devis-confie', messages, auteur)
}

/** Destinataires choisis dans le panneau « Suivi » */
export interface ChoixSuivi {
  /** Utilisateurs de l'application : notification + mail */
  utilisateurs?: string[]
  /** Techniciens / sous-traitants : mail à l'adresse de leur fiche */
  intervenants?: string[]
  /** Autres adresses : mail seulement */
  emails?: string[]
}

/**
 * Panneau « Suivi » : prévient les personnes choisies à l'enregistrement du devis, avec le message de l'auteur
 * (l'auteur compris s'il se choisit). Les personnes sans compte reçoivent seulement le mail, sans lien vers l'application.
 */
export async function prevenirSuiviDevis(d: DevisAffecte, par: Auteur, choix: ChoixSuivi, message: string | null | undefined, creation: boolean) {
  const uids = [...new Set(choix.utilisateurs ?? [])]
  const tids = [...new Set(choix.intervenants ?? [])]
  const adresses = [...new Set((choix.emails ?? []).map((e) => e.toLowerCase()))]
  if (!uids.length && !tids.length && !adresses.length) return
  const auteur = nomDe(par)
  const m: Message = {
    titre: creation ? `Nouveau devis ${d.numero}` : `Devis ${d.numero} mis à jour`,
    texte: message?.trim() || (creation ? `${auteur} a créé ce devis` : `${auteur} a modifié ce devis`),
    objet: creation ? `Nouveau devis ${d.numero}` : `Devis ${d.numero} mis à jour`,
    grosTitre: creation ? 'Nouveau devis à suivre' : 'Un devis a été mis à jour',
    phrase: `${auteur} ${creation ? 'a créé' : 'a modifié'} le devis ${d.numero} et vous en informe.`,
    message,
  }
  const utilisateurs = uids.length
    ? await prisma.utilisateur.findMany({ where: { id: { in: uids }, actif: true }, select: { id: true, prenom: true, email: true, emailSecondaire: true } })
    : []
  for (const u of utilisateurs) await notifier({ utilisateurId: u.id, type: 'devis-suivi', titre: m.titre, texte: m.texte, lien: `/devis/${d.id}`, par: auteur })

  const intervenants = tids.length ? await prisma.intervenant.findMany({ where: { id: { in: tids }, email: { not: null } }, select: { nom: true, email: true } }) : []
  // Une adresse déjà servie (compte de l'application) n'est pas reprise
  const dejaServies = new Set(utilisateurs.flatMap((u) => [u.email, u.emailSecondaire]).filter(Boolean))
  const destinataires: Destinataire[] = [
    ...utilisateurs.map((u) => ({ prenom: u.prenom, a: [u.email, u.emailSecondaire].filter((e): e is string => !!e), m, avecLien: true })),
    ...intervenants.filter((t) => !dejaServies.has(t.email!)).map((t) => ({ prenom: '', a: [t.email!], m, avecLien: false })),
    ...adresses.filter((a) => !dejaServies.has(a) && !intervenants.some((t) => t.email?.toLowerCase() === a)).map((a) => ({ prenom: '', a: [a], m, avecLien: false })),
  ]
  void envoyerMails(d.id, destinataires, auteur).catch((err: unknown) => logger.warn({ err, devisId: d.id }, 'Email sur le devis non envoyé'))
}

type Destinataire = { prenom: string; a: string[]; m: Message; avecLien: boolean; utilisateurId?: string }

/** Notifications dans l'application, puis emails en arrière-plan (l'enregistrement n'attend pas la messagerie) */
async function prevenir(d: DevisAffecte, type: string, messages: Map<string, Message>, auteur: string) {
  for (const [utilisateurId, m] of messages) {
    await notifier({ utilisateurId, type, titre: m.titre, texte: m.texte, lien: `/devis/${d.id}`, par: auteur })
  }
  const personnes = await prisma.utilisateur.findMany({
    where: { id: { in: [...messages.keys()] }, actif: true },
    select: { id: true, prenom: true, email: true, emailSecondaire: true },
  })
  // Aux deux adresses de la personne (pro et, si elle en a une, la seconde)
  const destinataires = personnes.map((p) => ({ prenom: p.prenom, a: [p.email, p.emailSecondaire].filter((e): e is string => !!e), m: messages.get(p.id)!, avecLien: true, utilisateurId: p.id }))
  void envoyerMails(d.id, destinataires, auteur).catch((err: unknown) => logger.warn({ err, devisId: d.id }, 'Email sur le devis non envoyé'))
}

async function envoyerMails(devisId: string, destinataires: Destinataire[], par: string) {
  const mode = env.AFFECTATIONS_ENVOI ?? env.ENVOI_MAIL
  if (mode === 'off' || !destinataires.length) return
  const devis = await prisma.devis.findUniqueOrThrow({ where: { id: devisId }, include: { client: { select: { nom: true } } } })
  for (const { prenom, a, m, avecLien, utilisateurId } of destinataires) {
    const donnees = {
      prenom,
      par,
      objet: m.objet,
      titre: m.grosTitre,
      phrase: m.phrase,
      message: m.message,
      numero: devis.numero,
      client: devis.client?.nom ?? null,
      adresse: [devis.adresse, [devis.codePostal, devis.ville].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      categorie: categorieLabel.label(devis.categorie),
      descriptif: devis.descriptif ?? '',
      passage: libellePassage(devis.datePassage, devis.heureDebut, devis.heureFin),
      lien: avecLien ? `${env.APP_URL}/devis/${devis.id}` : null,
    }
    try {
      await envoyerMail({ a, objet: m.objet, corps: texteDevisConfie(donnees), html: htmlDevisConfie(donnees) }, mode)
    } catch (err) {
      logger.warn({ err, devisId, utilisateurId, a }, 'Email sur le devis non envoyé')
    }
  }
}
