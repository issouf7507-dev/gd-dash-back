import type { NextFunction, Request, Response } from 'express'
import { z, type ZodType } from 'zod'
import { ValidationError } from '../lib/app-error.ts'

interface Schemas {
  body?: ZodType
  query?: ZodType
  params?: ZodType
}

/** Libellés des champs courants, pour un message d'erreur lisible (sinon le nom du champ) */
const LIBELLES: Record<string, string> = {
  email: 'E-mail',
  telephone: 'Téléphone',
  nom: 'Nom',
  prenom: 'Prénom',
  numero: 'Numéro',
  clientId: 'Client',
  adresse: 'Adresse',
  codePostal: 'Code postal',
  ville: 'Commune',
  montantHT: 'Montant HT',
  montantTTC: 'Montant TTC',
  dateReception: 'Date de réception',
  datePassage: 'Date de passage',
  envoyeLe: 'Date d’envoi',
  resultatLe: 'Date de réponse',
  objet: 'Objet',
  corps: 'Texte',
  siret: 'SIRET',
  domaineEmail: 'Domaine e-mail',
  emailFacturation: 'E-mail de facturation',
  delaiPaiementJours: 'Délai de paiement',
  remisePct: 'Remise',
  groupeId: 'Groupe',
  agenceId: 'Agence',
  telDirect: 'Téléphone direct',
  telPortable: 'Portable',
  remplacantId: 'Remplaçant',
}

/**
 * Valide body / query / params avec Zod. Les valeurs nettoyées (coercition, valeurs par défaut)
 * sont disponibles dans `res.locals.body`, `res.locals.query` et `res.locals.params`
 * (en Express 5, `req.query` est en lecture seule).
 * En cas d'erreur : 400, message qui nomme le premier champ en cause (« E-mail : Adresse e-mail invalide »),
 * et `details.champs` : message par champ, pour l'afficher sous le champ du formulaire.
 */
export function validate(schemas: Schemas) {
  return (req: Request, res: Response, next: NextFunction) => {
    const errors: Record<string, unknown> = {}
    const champs: Record<string, string> = {}
    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part]
      if (!schema) continue
      const result = schema.safeParse(req[part] ?? {})
      if (result.success) {
        res.locals[part] = result.data
        continue
      }
      errors[part] = z.flattenError(result.error)
      for (const issue of result.error.issues) {
        const cle = issue.path.map(String).join('.') || part
        champs[cle] ??= issue.message
      }
    }
    if (!Object.keys(errors).length) return next()
    const [premier] = Object.entries(champs)
    const message = premier ? `${LIBELLES[premier[0]] ?? premier[0]} : ${premier[1]}` : undefined
    next(new ValidationError({ ...errors, champs }, message))
  }
}
