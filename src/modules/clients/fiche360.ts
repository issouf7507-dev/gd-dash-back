// Fiche client à 360° (E37) : en une seule requête, ce que la fiche client ne trouve pas dans les listes déjà chargées
// (contrats, dossiers SAV, mails reçus du client ou de ses contacts) et les compteurs de toutes ses pièces.
// Chaque bloc suit les droits de la personne : null quand elle n'a pas accès au module.
import { Router } from 'express'
import { z } from 'zod'
import { BoiteDemande, StatutSav, type Prisma } from '../../generated/prisma/client.ts'
import { NotFoundError } from '../../lib/app-error.ts'
import { boiteDemande, statutDemande, statutSav, priseEnChargeSav } from '../../lib/labels.ts'
import { prisma } from '../../lib/prisma.ts'
import { ok } from '../../lib/response.ts'
import { aLaPage, requireAuth } from '../../middleware/auth.ts'
import { validate } from '../../middleware/validate.ts'
import { toContratDto } from '../contrats/routes.ts'

/** Mails renvoyés au plus sur la fiche (les plus récents) ; le compteur, lui, les compte tous */
const LIMITE_MAILS = 500

// Authentification posée sur la route seule : ce routeur est monté devant les autres routes /clients
export const clientFiche360Router = Router()

/** Mails rattachés au client : reconnus comme venant de lui, envoyés par l'un de ses contacts, ou classés dans l'un de ses dossiers SAV */
export const mailsDuClient = (clientId: string): Prisma.DemandeMailWhereInput => ({
  OR: [{ donnees: { path: '$.client.clientId', equals: clientId } }, { contact: { clientId } }, { dossierSav: { clientId } }],
})

clientFiche360Router.get('/:id/fiche-360', requireAuth, validate({ params: z.object({ id: z.string().min(1) }) }), async (_req, res) => {
  const id = res.locals.params.id as string
  const user = res.locals.user!
  if (!(await prisma.client.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundError('Client introuvable')
  // Mêmes accès que les modules : SAV avec la page Interventions ou Demandes, mails avec la page Demandes
  const voitSav = aLaPage(user, 'interventions') || aLaPage(user, 'demandes')
  const voitMails = aLaPage(user, 'demandes')

  const [devis, interventions, chantiers, factures, contrats, sav, mails, nbMails] = await Promise.all([
    prisma.devis.count({ where: { clientId: id } }),
    prisma.intervention.count({ where: { clientId: id } }),
    prisma.chantier.count({ where: { clientId: id } }),
    prisma.facture.count({ where: { OR: [{ clientId: id }, { chantier: { clientId: id } }] } }),
    prisma.contrat.findMany({ where: { clientId: id }, include: { passages: { orderBy: { ordre: 'asc' } } }, orderBy: { numero: 'desc' } }),
    voitSav
      ? prisma.dossierSav.findMany({
          where: { clientId: id },
          include: { chantier: { select: { numero: true } }, _count: { select: { demandes: true, interventions: true } } },
          orderBy: { ouvertLe: 'desc' },
        })
      : null,
    voitMails
      ? prisma.demandeMail.findMany({
          where: mailsDuClient(id),
          select: { id: true, recuLe: true, expediteur: true, objet: true, statut: true, boite: true, contact: { select: { nom: true } } },
          orderBy: { recuLe: 'desc' },
          take: LIMITE_MAILS,
        })
      : null,
    voitMails ? prisma.demandeMail.count({ where: mailsDuClient(id) }) : null,
  ])

  ok(res, {
    contrats: contrats.map((c) => toContratDto(c)),
    sav:
      sav?.map((d) => ({
        id: d.id,
        numero: d.numero,
        objet: d.objet,
        statut: statutSav.label(d.statut),
        priseEnCharge: priseEnChargeSav.label(d.priseEnCharge),
        chantierId: d.chantierId,
        chantierNumero: d.chantier?.numero ?? null,
        adresse: d.adresse,
        ouvertLe: d.ouvertLe.toISOString(),
        closLe: d.closLe?.toISOString() ?? null,
        nbMails: d._count.demandes,
        nbInterventions: d._count.interventions,
      })) ?? null,
    mails:
      mails?.map((m) => ({
        id: m.id,
        recuLe: m.recuLe.toISOString(),
        expediteur: m.expediteur,
        objet: m.objet,
        statut: statutDemande.label(m.statut),
        boite: boiteDemande.label(m.boite ?? BoiteDemande.DEVIS),
        contactNom: m.contact?.nom ?? null,
      })) ?? null,
    compteurs: {
      devis,
      interventions,
      chantiers,
      factures,
      contrats: contrats.length,
      sav: sav?.length ?? null,
      savEnCours: sav ? sav.filter((d) => d.statut === StatutSav.OUVERT || d.statut === StatutSav.PLANIFIE).length : null,
      mails: nbMails,
    },
  })
})
