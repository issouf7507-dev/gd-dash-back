import { Router } from 'express'
import { authRouter } from './modules/auth/routes.ts'
import { chantiersRouter, observationsRouter } from './modules/chantiers/routes.ts'
import { clientsRouter } from './modules/clients/routes.ts'
import { clientContactsRouter, clientsGroupesRouter, contactsRouter } from './modules/clients/contacts.ts'
import { clientFiche360Router } from './modules/clients/fiche360.ts'
import { fournisseursRouter } from './modules/fournisseurs/routes.ts'
import { gestionRouter } from './modules/gestion/routes.ts'
import { demandesDevisRouter } from './modules/demandes-mail/routes.ts'
import { devisRouter } from './modules/devis/routes.ts'
import { equipesRouter } from './modules/equipes/routes.ts'
import { facturesAchatRouter } from './modules/factures/achats.ts'
import { facturesRouter, reglementsRouter } from './modules/factures/routes.ts'
import { lignesFactureRouter } from './modules/factures/lignes.ts'
import { contratsRouter } from './modules/contrats/routes.ts'
import { savRouter } from './modules/sav/routes.ts'
import { rapportsRouter } from './modules/rapports/routes.ts'
import { rapportsPhotoRouter } from './modules/rapports-photo/routes.ts'
import { rapportsPhotoSuiteRouter } from './modules/rapports-photo/versions.ts'
import { rapportsPhotoDriveRouter } from './modules/rapports-photo/drive.ts'
import { retenuesRouter } from './modules/retenues/routes.ts'
import { importsDevisRouter } from './modules/import-mail/routes.ts'
import { healthRouter } from './modules/health/routes.ts'
import { relancesRouter } from './modules/relances/routes.ts'
import { notificationsRouter } from './modules/notifications/routes.ts'
import { ticketsRouter } from './modules/tickets/routes.ts'
import { intervenantsRouter } from './modules/intervenants/routes.ts'
import { interventionsRouter } from './modules/interventions/routes.ts'
import { utilisateursRouter } from './modules/utilisateurs/routes.ts'
import { agendaRouter, synchroApresEcriture } from './modules/agenda/routes.ts'
import { driveRouter } from './modules/drive/routes.ts'
import { numerosRouter } from './modules/numeros/routes.ts'
import { repriseRouter } from './modules/reprise/routes.ts'
import { reglagesRouter } from './modules/reglages/routes.ts'
import { signaturesRouter } from './modules/signatures/routes.ts'
import { preparationsRouter } from './modules/preparations/routes.ts'
import { consultationsRouter } from './modules/consultations/routes.ts'
import { commandesRouter } from './modules/commandes/routes.ts'
import { articlesRouter } from './modules/articles/routes.ts'
import { phasesRouter } from './modules/phases/routes.ts'
import { textesRouter } from './modules/textes/routes.ts'
import { ouvragesRouter } from './modules/ouvrages/routes.ts'
import { envoiDevisRouter } from './modules/devis/envoi.ts'
import { chiffrageRouter } from './modules/devis/chiffrage.ts'
import { tachesRouter } from './modules/taches/routes.ts'
import { immeublesApresEcriture } from './modules/immeubles/auto.ts'
import { immeublesRouter } from './modules/immeubles/routes.ts'
import { absencesRouter } from './modules/absences/routes.ts'
import { pointagesRouter } from './modules/pointages/routes.ts'
import { terrainRouter } from './modules/terrain/routes.ts'
import { importsAdciRouter, journalImportsAdci } from './modules/imports-adci/routes.ts'

/** Toutes les routes de l'API, montées sous /api */
export const apiRouter = Router()

apiRouter.use('/health', healthRouter)
// Google Agenda : toute écriture réussie sur ce qui y figure (interventions, chantiers, visites de devis, et leurs clients ou techniciens)
// déclenche la synchronisation
apiRouter.use(['/interventions', '/chantiers', '/devis', '/demandes-devis', '/imports-devis', '/clients', '/intervenants', '/drive'], synchroApresEcriture)
// Immeubles : après toute écriture réussie sur un dossier (ou un import), rattachement à l'immeuble de son adresse
apiRouter.use(['/devis', '/interventions', '/chantiers', '/contrats', '/factures', '/imports-devis', '/demandes-devis', '/reprise'], immeublesApresEcriture)
// Imports ADCI réussis : date notée dans le journal (tableaux de bord Chantiers et Facturation)
apiRouter.use(journalImportsAdci)
apiRouter.use('/agenda', agendaRouter)
apiRouter.use('/drive', driveRouter)
apiRouter.use('/auth', authRouter)
// Appli terrain des techniciens et sous-traitants (session propre, code PIN)
apiRouter.use('/terrain', terrainRouter)
apiRouter.use('/utilisateurs', utilisateursRouter)
apiRouter.use('/clients', clientsGroupesRouter, clientContactsRouter, clientFiche360Router, clientsRouter)
apiRouter.use('/contacts', contactsRouter)
apiRouter.use('/fournisseurs', fournisseursRouter)
apiRouter.use('/immeubles', immeublesRouter)
apiRouter.use('/gestion', gestionRouter)
apiRouter.use('/devis', devisRouter)
apiRouter.use('/imports-devis', importsDevisRouter)
apiRouter.use('/demandes-devis', demandesDevisRouter)
apiRouter.use('/equipes', equipesRouter)
apiRouter.use('/intervenants', intervenantsRouter)
apiRouter.use('/absences', absencesRouter)
apiRouter.use('/interventions', interventionsRouter)
apiRouter.use('/chantiers', chantiersRouter)
apiRouter.use('/pointages', pointagesRouter)
apiRouter.use('/observations', observationsRouter)
apiRouter.use('/contrats', contratsRouter)
apiRouter.use('/sav', savRouter)
// Rapports d'intervention reçus : correction tracée et transfert en facture brouillon (E06)
apiRouter.use('/rapports', rapportsRouter)
// Rapports photo composés au bureau (document client sans prix, jamais de devis ni de facture)
// Validation, versions, historique, mail préparé, devis ADCI et guide technicien : avant le routeur du lot 1a (chemins /historique… avant /:id)
apiRouter.use('/rapports-photo', rapportsPhotoDriveRouter)
apiRouter.use('/rapports-photo', rapportsPhotoSuiteRouter)
apiRouter.use('/rapports-photo', rapportsPhotoRouter)
// Les relances partagent le préfixe /factures (POST /factures/:id/relances, GET /factures/relances/envoi)
apiRouter.use('/factures', relancesRouter)
apiRouter.use('/factures-achat', facturesAchatRouter)
apiRouter.use('/retenues-garantie', retenuesRouter)
// Lignes de facture et TVA par taux (PUT /factures/:id/lignes, GET/PATCH /factures/lignes/reglages)
apiRouter.use('/factures', lignesFactureRouter)
apiRouter.use('/factures', facturesRouter)
apiRouter.use('/reglements', reglementsRouter)
apiRouter.use('/tickets', ticketsRouter)
apiRouter.use('/notifications', notificationsRouter)
apiRouter.use('/numeros', numerosRouter)
apiRouter.use('/reprise', repriseRouter)
apiRouter.use('/reglages', reglagesRouter)
apiRouter.use('/imports-adci', importsAdciRouter)
apiRouter.use('/signatures', signaturesRouter)
apiRouter.use('/preparations', preparationsRouter)
apiRouter.use('/consultations', consultationsRouter)
apiRouter.use('/commandes', commandesRouter)
apiRouter.use('/articles', articlesRouter)
apiRouter.use('/ouvrages', ouvragesRouter)
apiRouter.use('/phases', phasesRouter)
apiRouter.use('/textes', textesRouter)
apiRouter.use('/devis-chiffrage', chiffrageRouter)
apiRouter.use('/devis-envoi', envoiDevisRouter)
apiRouter.use('/taches', tachesRouter)
