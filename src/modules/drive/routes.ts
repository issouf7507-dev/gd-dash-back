// « Joindre depuis le Drive » : fichiers du Google Drive de l'entreprise rattachés (par lien) à une intervention, un devis
// ou un chantier. Le choix se fait dans le navigateur avec le sélecteur Google (Picker) ; l'API ne garde que le lien.
import { Router } from 'express'
import { z } from 'zod'
import { Prisma, Role, type FichierDrive } from '../../generated/prisma/client.ts'
import { env } from '../../config/env.ts'
import { NotFoundError } from '../../lib/app-error.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { requireAuth, requireRole } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'

export const driveRouter = Router()
driveRouter.use(requireAuth)

/** Les rôles du bureau rattachent et retirent des fichiers */
const peutEcrire = requireRole(Role.DIRECTION, Role.ADMIN, Role.CHARGE_AFFAIRES, Role.CONDUCTEUR, Role.ADCI)

const CIBLES = ['intervention', 'devis', 'chantier'] as const
type Cible = (typeof CIBLES)[number]
const CHAMP: Record<Cible, 'interventionId' | 'devisId' | 'chantierId'> = { intervention: 'interventionId', devis: 'devisId', chantier: 'chantierId' }

const cibleQuery = z.object({ cible: z.enum(CIBLES), id: z.string().min(1).max(191) })

const toDto = (f: FichierDrive) => ({ id: f.id, fichierId: f.fichierId, nom: f.nom, typeMime: f.typeMime, url: f.url, icone: f.icone, par: f.parNom, le: f.createdAt.toISOString() })

/** La cible existe-t-elle ? */
async function verifierCible(cible: Cible, id: string) {
  const existe =
    cible === 'intervention'
      ? await prisma.intervention.count({ where: { id } })
      : cible === 'devis'
        ? await prisma.devis.count({ where: { id } })
        : await prisma.chantier.count({ where: { id } })
  if (!existe) throw new NotFoundError(`${cible === 'devis' ? 'Devis' : cible === 'chantier' ? 'Chantier' : 'Intervention'} introuvable`)
}

/** Réglages du sélecteur Google (pas de secret : l'ID client et la clé d'API sont publics, restreints côté Google) */
driveRouter.get('/config', (_req, res) => {
  const actif = !!(env.GOOGLE_DRIVE_CLIENT_ID && env.GOOGLE_DRIVE_CLE_API)
  ok(res, actif ? { actif, clientId: env.GOOGLE_DRIVE_CLIENT_ID, cleApi: env.GOOGLE_DRIVE_CLE_API, projet: env.GOOGLE_DRIVE_PROJET || null, compte: env.GOOGLE_DRIVE_COMPTE || null } : { actif })
})

driveRouter.get('/fichiers', validate({ query: cibleQuery }), async (_req, res) => {
  const { cible, id } = res.locals.query as { cible: Cible; id: string }
  const fichiers = await prisma.fichierDrive.findMany({ where: { [CHAMP[cible]]: id }, orderBy: { createdAt: 'asc' } })
  ok(res, fichiers.map(toDto))
})

const fichierPicker = z.object({
  fichierId: z.string().trim().min(1).max(191),
  nom: z.string().trim().min(1).max(255),
  typeMime: z.string().trim().max(191).default('application/octet-stream'),
  url: z
    .string()
    .trim()
    .max(1000)
    .refine((u) => /^https:\/\/(drive|docs)\.google\.com\//.test(u), 'Lien Google Drive attendu'),
  icone: z
    .string()
    .trim()
    .max(500)
    .refine((u) => /^https:\/\//.test(u), 'Lien attendu')
    .nullable()
    .default(null),
})

/** Rattache les fichiers choisis ; un fichier déjà rattaché à la même cible n'est pas doublé */
driveRouter.post(
  '/fichiers',
  peutEcrire,
  validate({ body: cibleQuery.extend({ fichiers: z.array(fichierPicker).min(1).max(50) }) }),
  async (_req, res) => {
    const { cible, id, fichiers } = res.locals.body as { cible: Cible; id: string; fichiers: z.infer<typeof fichierPicker>[] }
    await verifierCible(cible, id)
    const u = res.locals.user!
    const parNom = `${u.prenom} ${u.nom}`.trim().slice(0, 191) || null
    for (const f of fichiers) {
      try {
        await prisma.fichierDrive.create({ data: { ...f, [CHAMP[cible]]: id, parNom } })
      } catch (err) {
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err
      }
    }
    const tous = await prisma.fichierDrive.findMany({ where: { [CHAMP[cible]]: id }, orderBy: { createdAt: 'asc' } })
    ok(res, tous.map(toDto), { status: 201 })
  },
)

/** Retire le lien (le fichier reste dans le Drive) */
driveRouter.delete('/fichiers/:id', peutEcrire, validate({ params: z.object({ id: z.string().min(1).max(191) }) }), async (_req, res) => {
  const { id } = res.locals.params as { id: string }
  const f = await prisma.fichierDrive.findUnique({ where: { id }, select: { id: true } })
  if (!f) throw new NotFoundError('Fichier introuvable')
  await prisma.fichierDrive.delete({ where: { id } })
  ok(res, { id })
})
