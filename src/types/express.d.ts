import type { Intervenant, Utilisateur } from '../generated/prisma/client.ts'

declare global {
  namespace Express {
    interface Locals {
      /** Utilisateur connecté, renseigné par requireAuth */
      user?: Utilisateur
      /** Technicien ou sous-traitant connecté à l'appli terrain, renseigné par requireTerrain */
      technicien?: Intervenant
    }
  }
}

export {}
