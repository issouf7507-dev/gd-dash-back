// Alertes automatiques de la fiche technicien : titre de séjour, autorisation de travail, visite médicale, habilitations.
// Plusieurs fois par jour, la direction et les administrateurs reçoivent une notification (cloche) à chaque palier :
// échéance à moins de 60 jours, à moins de 30 jours, puis dépassée. Chaque palier n'est signalé qu'une fois.
import { echeances, type Echeance } from '@gd/shared/techniciens'
import { Role } from '../../generated/prisma/client.ts'
import { isoDate } from '../../lib/dates.ts'
import { logger } from '../../lib/logger.ts'
import { prisma } from '../../lib/prisma.ts'
import { notifier } from '../notifications/routes.ts'

export const TYPE_ALERTE = 'echeance-technicien'
const INTERVALLE = 6 * 60 * 60 * 1000

const palier = (e: Echeance) =>
  e.niveau === 'expiree' ? `expiré(e) depuis le ${e.date.split('-').reverse().join('/')}` : e.niveau === 'urgente' ? 'à échéance dans moins de 30 jours' : 'à échéance dans moins de 60 jours'

/** Crée les notifications manquantes ; renvoie le nombre créé. */
export async function verifierEcheances(aujourdhui = new Date().toISOString().slice(0, 10)) {
  const [techniciens, destinataires] = await Promise.all([
    prisma.intervenant.findMany({ where: { actif: true }, include: { habilitations: { select: { libelle: true, dateExpiration: true } } } }),
    prisma.utilisateur.findMany({ where: { actif: true, role: { in: [Role.DIRECTION, Role.ADMIN] } }, select: { id: true } }),
  ])
  if (!destinataires.length) return 0
  const deja = new Set(
    (await prisma.notification.findMany({ where: { type: TYPE_ALERTE }, select: { utilisateurId: true, titre: true } })).map((n) => `${n.utilisateurId}|${n.titre}`),
  )
  let crees = 0
  for (const t of techniciens) {
    const liste = echeances(
      {
        titreSejourExpiration: isoDate(t.titreSejourExpiration),
        autorisationTravailExpiration: isoDate(t.autorisationTravailExpiration),
        visiteMedicaleProchaine: isoDate(t.visiteMedicaleProchaine),
      },
      t.habilitations.map((h) => ({ libelle: h.libelle, dateExpiration: isoDate(h.dateExpiration) })),
      aujourdhui,
    ).filter((e) => e.niveau !== 'ok')
    for (const e of liste) {
      // Le titre porte l'échéance et le palier : une nouvelle date ou un nouveau palier donne une nouvelle notification
      const titre = `${t.nom} : ${e.objet} ${palier(e)}`.slice(0, 200)
      const texte = `${e.objet} de ${t.nom} : échéance le ${e.date.split('-').reverse().join('/')}.`
      for (const d of destinataires) {
        if (deja.has(`${d.id}|${titre}`)) continue
        await notifier({ utilisateurId: d.id, type: TYPE_ALERTE, titre, texte, lien: `/referentiels/intervenants/${t.id}` })
        deja.add(`${d.id}|${titre}`)
        crees++
      }
    }
  }
  return crees
}

/** Vérification au démarrage (après une minute) puis toutes les 6 heures ; renvoie la fonction d'arrêt. */
export function demarrerAlertesTechniciens() {
  const lancer = () => void verifierEcheances().catch((err) => logger.error({ err }, 'alertes techniciens : vérification en échec'))
  const premier = setTimeout(lancer, 60_000)
  const suivant = setInterval(lancer, INTERVALLE)
  premier.unref()
  suivant.unref()
  return () => {
    clearTimeout(premier)
    clearInterval(suivant)
  }
}
