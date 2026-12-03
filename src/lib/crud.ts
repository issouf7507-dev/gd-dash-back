import { z } from 'zod'
import { Prisma } from '../generated/prisma/client.ts'
import { ConflictError, ValidationError } from './app-error.ts'
import { isUniqueViolation } from './prisma-errors.ts'

/** Montant en euros (Decimal Prisma → number), null conservé. */
export const montant = (d: Prisma.Decimal | null) => (d === null ? null : Number(d))

/**
 * Schéma de modification (PATCH) : tous les champs facultatifs, SANS leurs valeurs par défaut
 * (sinon un champ non envoyé serait remis à sa valeur par défaut).
 */
export const partielSansDefauts = <S extends z.ZodRawShape>(schema: z.ZodObject<S>) =>
  z.object(Object.fromEntries(Object.entries(schema.shape).map(([k, sc]) => [k, (sc instanceof z.ZodDefault ? (sc.unwrap() as z.ZodType) : (sc as z.ZodType)).optional()]))) as unknown as ReturnType<
    z.ZodObject<S>['partial']
  >

/** Retire les clés `undefined` (champs absents d'un PATCH) pour ne mettre à jour que ce qui est envoyé. */
export const defini = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>

/**
 * Traduit les erreurs Prisma d'une écriture : numéro déjà pris (409),
 * ou référence vers un élément inexistant (client, chantier… : 400 sur le champ concerné).
 */
export function erreurEcriture(numeroPris: string, champ: string, introuvable: string) {
  return (err: unknown): never => {
    if (isUniqueViolation(err)) throw new ConflictError(numeroPris)
    if (err instanceof Prisma.PrismaClientKnownRequestError && (err.code === 'P2003' || err.code === 'P2025')) {
      throw new ValidationError({ body: { fieldErrors: { [champ]: [introuvable] } } })
    }
    throw err
  }
}
