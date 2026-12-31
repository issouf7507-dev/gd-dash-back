import { z } from 'zod'

// Variables d'environnement validées au démarrage : l'API refuse de démarrer si l'une est absente ou invalide.
/** Mode d'envoi propre à un type d'email ; vide ou absent : celui de ENVOI_MAIL (.env.example laisse ces lignes vides) */
const modeEnvoiFacultatif = z.preprocess((v) => (v === '' ? undefined : v), z.enum(['off', 'dossier', 'graph']).optional())

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  /** Interface d'écoute. En production : 127.0.0.1, pour que l'API ne soit joignable que par Nginx. Vide : toutes. */
  HOST: z.string().optional().transform((v) => v || undefined),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().startsWith('mysql://', 'DATABASE_URL doit commencer par mysql://'),
  CORS_ORIGIN: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET doit faire au moins 32 caractères'),
  SESSION_HOURS: z.coerce.number().positive().default(8),
  /** Clé de chiffrement des données sensibles (codes d'accès), 32 octets en base64. Vide : dérivée de JWT_SECRET */
  CLE_CHIFFREMENT: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  /** Durée de la session quand « Se souvenir de moi » est coché à la connexion */
  SESSION_SOUVENIR_JOURS: z.coerce.number().positive().default(30),

  // Import des devis depuis les mails SolutionsBTP (voir .claude/tasks/PLAN_IMPORT_DEVIS_MAIL.md)
  /** off : désactivé · dossier : lit des fichiers .eml (développement) · imap : lit une boîte mail (Gmail…) */
  IMPORT_MAIL_SOURCE: z.enum(['off', 'dossier', 'imap']).default('off'),
  IMPORT_MAIL_DOSSIER: z.string().default('data/mails-entrants'),
  /** Où sont conservés les PDF des devis importés */
  IMPORT_MAIL_STOCKAGE: z.string().default('data/imports'),
  IMPORT_MAIL_INTERVALLE_MIN: z.coerce.number().min(1).default(5),
  /** true : les mails sans anomalie créent directement le devis. false : tout passe par « À vérifier ». */
  IMPORT_MAIL_AUTO: z.stringbool().default(false),
  /** Ne garder que les mails de ces expéditeurs (adresses ou domaines, séparés par des virgules). Vide : tous. */
  IMPORT_MAIL_EXPEDITEURS: z.string().default(''),
  IMAP_HOST: z.string().default('imap.gmail.com'),
  IMAP_PORT: z.coerce.number().int().positive().default(993),
  IMAP_USER: z.string().default(''),
  IMAP_PASSWORD: z.string().default(''),
  /** Libellé Gmail (= dossier IMAP) à relever */
  IMAP_LIBELLE: z.string().default('GD-Devis'),
  /** Nombre de jours relus à chaque relève (les mails déjà traités sont reconnus et sautés) */
  IMAP_JOURS: z.coerce.number().int().min(1).default(30),

  // Demandes de devis des clients relevées dans la boîte contact@ (Outlook / Microsoft 365)
  /** off : désactivé · dossier : lit des fichiers .eml (développement) · graph : lit la boîte Outlook via Microsoft Graph */
  DEMANDES_SOURCE: z.enum(['off', 'dossier', 'graph']).default('off'),
  DEMANDES_DOSSIER: z.string().default('data/demandes-entrantes'),
  /** Dossier où sont conservées les pièces jointes des demandes */
  DEMANDES_STOCKAGE: z.string().default('data/demandes'),
  DEMANDES_INTERVALLE_MIN: z.coerce.number().min(1).default(5),
  /** Nombre de jours relus à chaque relève (les mails déjà traités sont reconnus et sautés) */
  DEMANDES_JOURS: z.coerce.number().int().min(1).default(14),
  /** Délai de traitement attendu, en jours ouvrés : une demande de devis (ou une demande affectée) à traiter au-delà est en retard */
  DEMANDES_DELAI_JOURS: z.coerce.number().min(0.5).default(2),
  /** Application Microsoft Entra autorisée à lire la boîte (permission Mail.Read de type « Application ») */
  GRAPH_TENANT_ID: z.string().default(''),
  GRAPH_CLIENT_ID: z.string().default(''),
  GRAPH_CLIENT_SECRET: z.string().default(''),
  GRAPH_BOITE: z.string().default('contact@gdcouverture.fr'),
  /** Dossier Outlook relevé (inbox = Boîte de réception) */
  GRAPH_DOSSIER: z.string().default('inbox'),

  // Envoi des emails sortants (relances de facture)
  /** off : l'email s'ouvre dans la messagerie de l'utilisateur · dossier : écrit des .eml (développement) · graph : envoyé depuis GRAPH_BOITE */
  ENVOI_MAIL: z.enum(['off', 'dossier', 'graph']).default('off'),
  ENVOI_MAIL_DOSSIER: z.string().default('data/mails-sortants'),
  /** Pièces jointes des mails envoyés depuis l'application (à inclure dans les sauvegardes) */
  ENVOI_MAIL_PIECES: z.string().default('data/mails-envoyes'),
  /** Adresse(s) prévenue(s) à chaque nouveau ticket de support, séparées par des virgules. Vide : pas d'email */
  TICKETS_EMAIL: z.string().default(''),
  /** Envoi des emails de tickets, s'il doit différer de ENVOI_MAIL (ex. graph en local pour les recevoir vraiment). Vide : ENVOI_MAIL */
  TICKETS_ENVOI: modeEnvoiFacultatif,
  /** Envoi des emails d'invitation (accès), s'il doit différer de ENVOI_MAIL. Vide : ENVOI_MAIL */
  INVITATIONS_ENVOI: modeEnvoiFacultatif,
  /** Envoi des emails « demande affectée », s'il doit différer de ENVOI_MAIL. Vide : ENVOI_MAIL */
  AFFECTATIONS_ENVOI: modeEnvoiFacultatif,
  /** Envoi des emails de validation des chantiers (demande et décision), s'il doit différer de ENVOI_MAIL. Vide : ENVOI_MAIL */
  VALIDATIONS_ENVOI: modeEnvoiFacultatif,
  /** Dossier des photos du journal de chantier */
  PHOTOS_STOCKAGE: z.string().default('data/photos'),
  /** Dossier des pièces jointes des interventions (à inclure dans les sauvegardes) */
  PIECES_INTERVENTIONS_STOCKAGE: z.string().default('data/pieces-interventions'),
  /** Dossier des photos des rapports photo composés au bureau (à inclure dans les sauvegardes) */
  RAPPORTS_PHOTO_STOCKAGE: z.string().default('data/rapports-photo'),
  /** Dossier des photos, dictées et signatures envoyées de l'appli terrain (à inclure dans les sauvegardes) */
  TERRAIN_STOCKAGE: z.string().default('data/terrain'),
  /** Reformulation des rapports (API Claude) : sans clé, les boutons « Reformuler » sont désactivés */
  ANTHROPIC_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  IA_MODELE: z.string().default('claude-opus-5-5'),
  /** Dossier des factures importées sur les chantiers (vente et achat) */
  FACTURES_STOCKAGE: z.string().default('data/factures'),
  /** Dossier des PDF de devis envoyés aux clients : à inclure dans les sauvegardes */
  DEVIS_STOCKAGE: z.string().default('data/devis'),
  /** Dossier des fichiers joints aux lignes des devis (photos, plans…) : à inclure dans les sauvegardes */
  DEVIS_PIECES_STOCKAGE: z.string().default('data/devis-pieces'),
  /** Dossier des documents des fiches techniciens (titres de séjour, aptitudes…) : à inclure dans les sauvegardes */
  TECHNICIENS_DOCUMENTS_STOCKAGE: z.string().default('data/documents-techniciens'),
  /** Adresse publique du front, pour les liens envoyés par email (invitation, mot de passe oublié). Vide : CORS_ORIGIN. */
  APP_URL: z.string().optional().transform((v) => v || undefined),
  /** Essai d'un autre rôle par un Admin : on, off ; sans valeur, ouvert partout sauf en production (staging compris) */
  ESSAI_ROLE: z.enum(['on', 'off']).optional(),
  /** Synchronisation des interventions et chantiers avec Google Agenda : off · google */
  AGENDA_SYNC: z.enum(['off', 'google', 'lecture']).default('off'),
  /** Clé JSON du compte de service Google (contenu du fichier, brut ou en base64) */
  GOOGLE_COMPTE_SERVICE: z.string().default(''),
  /** ID de l'agenda Google des interventions (partagé avec le compte de service, droit « Modifier les événements ») */
  GOOGLE_AGENDA_INTERVENTIONS: z.string().default(''),
  /** ID de l'agenda des chantiers ; vide : chantiers non synchronisés (mettre le même ID pour un agenda commun) */
  GOOGLE_AGENDA_CHANTIERS: z.string().default(''),
  /** ID de l'agenda des visites de devis planifiées ; vide : celui des interventions */
  GOOGLE_AGENDA_DEVIS: z.string().default(''),
  /** Intervalle (minutes) de la synchronisation de rattrapage ; chaque enregistrement la déclenche aussi tout de suite */
  AGENDA_INTERVALLE_MIN: z.coerce.number().int().min(1).max(1440).default(10),
  /**
   * « Joindre depuis le Drive » (sélecteur Google Picker, dans le navigateur) : ID client OAuth (type Application Web),
   * clé d'API (restreinte à l'API Picker et au domaine du front), numéro du projet Google Cloud. Vide : bouton désactivé.
   */
  GOOGLE_DRIVE_CLIENT_ID: z.string().default(''),
  GOOGLE_DRIVE_CLE_API: z.string().default(''),
  GOOGLE_DRIVE_PROJET: z.string().default(''),
  /** Compte Google proposé à la connexion (le Drive de l'entreprise) */
  GOOGLE_DRIVE_COMPTE: z.string().default(''),
})

const parsed = schema.safeParse(process.env)
if (!parsed.success) {
  console.error('❌ Variables d’environnement invalides :', z.flattenError(parsed.error).fieldErrors)
  process.exit(1)
}

if (parsed.data.IMPORT_MAIL_SOURCE === 'imap' && (!parsed.data.IMAP_USER || !parsed.data.IMAP_PASSWORD)) {
  console.error('❌ IMPORT_MAIL_SOURCE=imap : renseignez IMAP_USER et IMAP_PASSWORD dans server/.env')
  process.exit(1)
}

if (parsed.data.DEMANDES_SOURCE === 'graph' && (!parsed.data.GRAPH_TENANT_ID || !parsed.data.GRAPH_CLIENT_ID || !parsed.data.GRAPH_CLIENT_SECRET)) {
  console.error('❌ DEMANDES_SOURCE=graph : renseignez GRAPH_TENANT_ID, GRAPH_CLIENT_ID et GRAPH_CLIENT_SECRET dans server/.env')
  process.exit(1)
}

if (parsed.data.AGENDA_SYNC !== 'off' && (!parsed.data.GOOGLE_COMPTE_SERVICE || !parsed.data.GOOGLE_AGENDA_INTERVENTIONS)) {
  console.error(`❌ AGENDA_SYNC=${parsed.data.AGENDA_SYNC} : renseignez GOOGLE_COMPTE_SERVICE et GOOGLE_AGENDA_INTERVENTIONS dans server/.env`)
  process.exit(1)
}

if (parsed.data.ENVOI_MAIL === 'graph' && (!parsed.data.GRAPH_TENANT_ID || !parsed.data.GRAPH_CLIENT_ID || !parsed.data.GRAPH_CLIENT_SECRET)) {
  console.error('❌ ENVOI_MAIL=graph : renseignez GRAPH_TENANT_ID, GRAPH_CLIENT_ID et GRAPH_CLIENT_SECRET dans server/.env')
  process.exit(1)
}

export const env = { ...parsed.data, APP_URL: (parsed.data.APP_URL ?? parsed.data.CORS_ORIGIN).replace(/\/$/, '') }
export const isProd = env.NODE_ENV === 'production'

/** Un Admin peut-il essayer les autres rôles ? Partout sauf en production, sauf réglage ESSAI_ROLE (staging : adresse « staging ») */
export const essaiRoleOuvert = () => (env.ESSAI_ROLE ? env.ESSAI_ROLE === 'on' : !isProd || /staging/i.test(env.APP_URL))
