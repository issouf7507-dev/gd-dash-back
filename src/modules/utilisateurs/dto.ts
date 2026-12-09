import type { Utilisateur } from '../../generated/prisma/client.ts'
import { roleLabel } from '../../lib/labels.ts'

/** Représentation publique d'un utilisateur (jamais le hash du mot de passe). */
export function toUtilisateurDto(u: Utilisateur) {
  return {
    id: u.id,
    prenom: u.prenom,
    nom: u.nom,
    email: u.email,
    emailSecondaire: u.emailSecondaire,
    role: roleLabel(u.role),
    actif: u.actif,
    aMotDePasse: u.passwordHash !== null,
    /** Mot de passe provisoire : à la première connexion, la personne choisit de le garder ou de le changer */
    choixMotDePasse: u.choixMotDePasse,
    /** Pages ouvertes à la personne ; null : celles de son rôle */
    pages: Array.isArray(u.pages) ? (u.pages as string[]) : null,
  }
}
