// Données de test pour l'environnement LOCAL : techniciens (fiches complètes, contrats et taux, heures, commentaires),
// sous-traitants et intérimaire, interventions, chantiers (équipe et grille budgétaire), devis et comptes de test.
// Relançable sans doublon. Tout est marqué « (test) » / DGD26-T… / *.test@gd.local pour être retiré d'un coup.
//   pnpm db:donnees-test             → crée ou met à jour les données de test
//   pnpm db:donnees-test --nettoyer  → les supprime
// Refuse de tourner sur une base qui n'est pas locale.
import { Categorie, NatureHeure, Planification, Prisma, Role, StatutADCI, StatutChantier, ThemeSuivi, TypeChantier, TypeIntervenant, ValidationIntervention } from '../src/generated/prisma/client.ts'
import { syntheseBudget, type BudgetChantier, type Valeurs } from '@gd/shared/budget'
import { coutHoraire, MODES_TARIF, type ContratTechnicien } from '@gd/shared/techniciens'
import { hashPassword } from '../src/lib/password.ts'
import { prisma } from '../src/lib/prisma.ts'

/** Mot de passe des comptes de test (modifiable avec TEST_PASSWORD dans .env) */
const MOT_DE_PASSE = process.env.TEST_PASSWORD || 'Essai-Local-2026'

const TECHNICIENS: ({ nom: string; type: TypeIntervenant; specialites: string[]; telephone: string } & Partial<Pick<Prisma.IntervenantCreateInput, 'contrat' | 'categorieSalarie' | 'qualification' | 'qualificationComplement' | 'nature' | 'modeTarif' | 'tauxBrut' | 'coefCharge' | 'prixVente' | 'panier' | 'panierComplementaire' | 'transport' | 'heuresHebdo'>>)[] = [
  { nom: 'Karim BENALI (test)', type: TypeIntervenant.INTERNE, specialites: ['Couverture'], telephone: '06 00 00 00 01' },
  { nom: 'Lucas MARTIN (test)', type: TypeIntervenant.INTERNE, specialites: ['Couverture', 'Étanchéité'], telephone: '06 00 00 00 02' },
  { nom: 'Moussa DIALLO (test)', type: TypeIntervenant.INTERNE, specialites: ['Plomberie'], telephone: '06 00 00 00 03' },
  { nom: 'Jean DUPUIS (test)', type: TypeIntervenant.INTERNE, specialites: ['Ravalement / Peinture'], telephone: '06 00 00 00 04' },
  { nom: 'Samir HADDAD (test)', type: TypeIntervenant.INTERNE, specialites: ['Couverture', 'Plomberie'], telephone: '06 00 00 00 05' },
  { nom: 'Toitures Express (test)', type: TypeIntervenant.SOUS_TRAITANT, specialites: ['Couverture'], telephone: '01 00 00 00 01', contrat: 'Sous-traitance', nature: 'Couvreur zingueur, équipe de 2', modeTarif: 'Journalier', tauxBrut: 320, coefCharge: 1, prixVente: 480 },
  { nom: 'Étanch’Pro (test)', type: TypeIntervenant.SOUS_TRAITANT, specialites: ['Étanchéité'], telephone: '01 00 00 00 02', contrat: 'Sous-traitance', nature: 'Étanchéité bitume et résine', modeTarif: 'Horaire', tauxBrut: 48, coefCharge: 1, prixVente: 70 },
  { nom: 'Plomberie Rapide (test)', type: TypeIntervenant.SOUS_TRAITANT, specialites: ['Plomberie'], telephone: '01 00 00 00 03', contrat: 'Sous-traitance', nature: 'Plombier chauffagiste', modeTarif: 'Journalier', tauxBrut: 290, coefCharge: 1, prixVente: 420 },
  // Intérimaire : taux de l'agence = brut × coefficient de l'agence
  { nom: 'Kevin LEROY (test)', type: TypeIntervenant.INTERNE, specialites: ['Couverture'], telephone: '06 00 00 00 06', contrat: 'Intérim', categorieSalarie: 'Ouvrier', qualification: 'Manœuvre couvreur', nature: 'Agence Intérim Exemple', modeTarif: 'Horaire', tauxBrut: 12.5, coefCharge: 2.05, prixVente: 42, panier: 9.5, heuresHebdo: 35 },
  // Nouvel arrivant dont le taux n'est pas encore saisi : montre l'alerte « taux non renseigné »
  { nom: 'Ibrahim KONE (test)', type: TypeIntervenant.INTERNE, specialites: ['Plomberie'], telephone: '06 00 00 00 07', contrat: 'CDD', categorieSalarie: 'Ouvrier', qualification: 'Plombier N2' },
]

const COMPTES: { prenom: string; nom: string; email: string; role: Role }[] = [
  { prenom: 'Adci', nom: 'Test', email: 'adci.test@gd.local', role: Role.ADCI },
  { prenom: 'Conducteur', nom: 'Test', email: 'conducteur.test@gd.local', role: Role.CONDUCTEUR },
  { prenom: 'Direction', nom: 'Test', email: 'direction.test@gd.local', role: Role.DIRECTION },
]

const DEVIS: { numero: string; categorie: Categorie; adresse: string; descriptif: string }[] = [
  { numero: 'DGD26-T001', categorie: Categorie.COUVERTURE, adresse: '12 rue de Rennes, 75006 PARIS', descriptif: 'Recherche de fuite et remplacement de tuiles' },
  { numero: 'DGD26-T002', categorie: Categorie.PLOMBERIE, adresse: '5 avenue Foch, 75116 PARIS', descriptif: 'Remplacement d’une descente d’eaux pluviales' },
  { numero: 'DGD26-T003', categorie: Categorie.ETANCHEITE, adresse: '20 boulevard Haussmann, 75009 PARIS', descriptif: 'Réfection de l’étanchéité d’une terrasse' },
  { numero: 'DGD26-T004', categorie: Categorie.RAVALEMENT_PEINTURE, adresse: '8 rue Lepic, 75018 PARIS', descriptif: 'Ravalement de la courette' },
]

// ─── Fiches techniciens ──────────────────────────────────────

const JOUR = 86_400_000
const aujourdhui = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z')
/** Date à minuit UTC, décalée de n jours par rapport à aujourd'hui */
const dans = (n: number) => new Date(aujourdhui.getTime() + n * JOUR)
const iso = (d: Date) => d.toISOString().slice(0, 10)

/** Hasard reproductible (mêmes données à chaque lancement) */
function hasard(graine: number) {
  let x = graine
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648
    return x / 2_147_483_648
  }
}

/**
 * Fiches des techniciens internes. Les échéances sont placées par rapport à aujourd'hui pour montrer
 * tous les niveaux d'alerte : dépassée, moins de 30 jours, moins de 60 jours, et sans alerte.
 */
const FICHES: Record<string, Prisma.IntervenantUpdateInput & { habilitations: [string, number | null, number | null][]; productivite: number }> = {
  'Karim BENALI (test)': {
    contrat: 'CDI', categorieSalarie: 'Ouvrier', qualification: 'Chef d’équipe - N4P2', qualificationComplement: 'Couvreur zingueur, travaux sur cordes', nature: 'Temps plein', tauxBrut: 21.5, coefCharge: 1.45, prixVente: 65, panier: 11.4, panierComplementaire: 4, transport: 6,
    pseudo: 'Karim',
    poste: 'Chef d’équipe',
    email: 'karim.benali@exemple.fr',
    societe: 'G.D. Couverture',
    dateNaissance: new Date('1984-03-12T00:00:00Z'),
    dateEntree: new Date('2019-09-02T00:00:00Z'),
    vehiculeType: 'Renault Master',
    vehiculeImmatriculation: 'GD-101-KB',
    visiteMedicaleDerniere: dans(-700),
    visiteMedicaleProchaine: dans(-12), // dépassée
    habilitations: [
      ['Travail en hauteur', -900, 200],
      ['B1V – habilitation électrique', -1000, 18], // < 30 j
    ],
    productivite: 0.86,
  },
  'Lucas MARTIN (test)': {
    contrat: 'CDI', categorieSalarie: 'Ouvrier', qualification: 'Compagnon professionnel - N3P1', qualificationComplement: 'Couverture et étanchéité', nature: 'Temps plein', tauxBrut: 16.8, coefCharge: 1.45, prixVente: 52, panier: 11.4, transport: 4,
    pseudo: 'Lucas',
    poste: 'Compagnon',
    email: 'lucas.martin@exemple.fr',
    societe: 'G.D. Couverture',
    dateNaissance: new Date('1995-07-21T00:00:00Z'),
    dateEntree: new Date('2022-02-14T00:00:00Z'),
    vehiculeType: 'Renault Kangoo',
    vehiculeImmatriculation: 'GD-202-LM',
    visiteMedicaleDerniere: dans(-300),
    visiteMedicaleProchaine: dans(430),
    habilitations: [
      ['Travail en hauteur', -500, 600],
      ['Port du harnais', -400, 45], // < 60 j
    ],
    productivite: 0.8,
  },
  'Moussa DIALLO (test)': {
    contrat: 'CDD', categorieSalarie: 'Ouvrier', qualification: 'Ouvrier qualifié - N2', qualificationComplement: 'Plomberie sanitaire', nature: 'CDD 12 mois', tauxBrut: 14.9, coefCharge: 1.45, prixVente: 48, panier: 11.4,
    pseudo: 'Moussa',
    poste: 'Ouvrier qualifié',
    email: 'moussa.diallo@exemple.fr',
    societe: 'G.D. Couverture',
    dateNaissance: new Date('1991-11-03T00:00:00Z'),
    dateEntree: new Date('2023-05-02T00:00:00Z'),
    vehiculeType: 'Peugeot Partner',
    vehiculeImmatriculation: 'GD-303-MD',
    titreSejourExpiration: dans(24), // < 30 j
    autorisationTravailExpiration: dans(52), // < 60 j
    visiteMedicaleDerniere: dans(-200),
    visiteMedicaleProchaine: dans(530),
    habilitations: [['Soudure cuivre', -600, null]],
    productivite: 0.78,
  },
  'Jean DUPUIS (test)': {
    contrat: 'CDI', categorieSalarie: 'Ouvrier', qualification: 'Compagnon professionnel - N3P2', qualificationComplement: 'Ravalement, peinture façade', nature: 'Temps plein', tauxBrut: 18.2, coefCharge: 1.45, prixVente: 55, panier: 11.4, transport: 4,
    pseudo: 'Jeannot',
    poste: 'Compagnon',
    email: 'jean.dupuis@exemple.fr',
    societe: 'G.D. Ravalement',
    dateNaissance: new Date('1979-01-30T00:00:00Z'),
    dateEntree: new Date('2018-04-09T00:00:00Z'),
    vehiculeType: 'Citroën Jumpy',
    vehiculeImmatriculation: 'GD-404-JD',
    visiteMedicaleDerniere: dans(-100),
    visiteMedicaleProchaine: dans(630),
    habilitations: [
      ['Échafaudage (R408)', -800, -5], // dépassée
      ['Amiante SS4', -300, 400],
    ],
    productivite: 0.83,
  },
  'Samir HADDAD (test)': {
    contrat: 'Apprentissage', categorieSalarie: 'Ouvrier', qualification: 'Apprenti couvreur', qualificationComplement: 'CAP couvreur, 2e année', nature: 'Alternance', modeTarif: 'Horaire', tauxBrut: 7.9, coefCharge: 1.1, prixVente: 30, panier: 6,
    pseudo: 'Samir',
    poste: 'Apprenti',
    email: 'samir.haddad@exemple.fr',
    societe: 'G.D. Couverture',
    dateNaissance: new Date('2006-06-15T00:00:00Z'),
    dateEntree: new Date('2025-09-01T00:00:00Z'),
    heuresHebdo: 35,
    visiteMedicaleDerniere: dans(-90),
    visiteMedicaleProchaine: dans(275),
    habilitations: [['Travail en hauteur', -80, 1000]],
    productivite: 0.68,
  },
}

const COMMENTAIRES: [ThemeSuivi, string][] = [
  [ThemeSuivi.QUALITE, 'Finitions soignées sur la reprise de couverture, le client a remercié l’équipe.'],
  [ThemeSuivi.RENDEMENT, 'Chantier terminé avec une demi-journée d’avance sur le prévisionnel.'],
  [ThemeSuivi.COMPORTEMENT, 'Ponctuel et respectueux des consignes de sécurité ; bon contact avec les occupants.'],
  [ThemeSuivi.COMPETENCES, 'Maîtrise le zinc et les relevés ; à former sur la pose d’ardoise au crochet.'],
  [ThemeSuivi.AMELIORATION, 'Penser à remplir la feuille d’heures le jour même et à photographier l’avant/après.'],
  [ThemeSuivi.RENDEMENT, 'Deux retours sur la même fuite ce mois-ci : vérifier les raccords avant de quitter le chantier.'],
]

/** Heures du 1er janvier de l'an dernier à aujourd'hui : validées sauf les 10 derniers jours. */
function heuresFictives(intervenantId: string, productivite: number, dateEntree: Date, graine: number, auteurs: { saisie: string; valide: string }) {
  const r = hasard(graine)
  const lignes: Prisma.HeureTechnicienCreateManyInput[] = []
  const debut = new Date(Date.UTC(aujourdhui.getUTCFullYear() - 1, 0, 1))
  for (let d = Math.max(debut.getTime(), dateEntree.getTime()); d <= aujourdhui.getTime(); d += JOUR) {
    const jour = new Date(d)
    const j = jour.getUTCDay()
    if (j === 0 || j === 6) continue
    const validee = d < aujourdhui.getTime() - 10 * JOUR
    const base = { intervenantId, date: jour, saisieParId: auteurs.saisie, validee, valideParId: validee ? auteurs.valide : null, valideLe: validee ? new Date(d + 7 * JOUR) : null }
    const mois = jour.getUTCMonth()
    // Congés d'été (2 semaines en août) et de fin d'année
    if ((mois === 7 && jour.getUTCDate() >= 4 && jour.getUTCDate() <= 15) || (mois === 11 && jour.getUTCDate() >= 24)) {
      lignes.push({ ...base, heures: 7, nature: NatureHeure.ABSENCE, commentaire: 'Congés payés' })
      continue
    }
    const tirage = r()
    if (tirage < 0.03) {
      lignes.push({ ...base, heures: 7, nature: NatureHeure.ABSENCE, commentaire: 'Maladie' })
      continue
    }
    if (tirage < 0.055) {
      lignes.push({ ...base, heures: 7, nature: NatureHeure.RECUPERATION, commentaire: 'Récupération' })
      continue
    }
    // Journée de 7 h, parfois prolongée (surtout au printemps et à l'automne), partagée entre productif et non productif
    const charge = mois >= 3 && mois <= 5 ? 1 : mois >= 8 && mois <= 10 ? 0.8 : 0.3
    const total = Math.round((7 + (r() < 0.35 ? 0.5 + r() * 2 * charge : 0)) * 4) / 4
    const productives = Math.round(total * Math.min(1, productivite + (r() - 0.5) * 0.2) * 4) / 4
    lignes.push({ ...base, heures: productives, nature: NatureHeure.PRODUCTIVE })
    if (total - productives > 0) lignes.push({ ...base, heures: total - productives, nature: NatureHeure.NON_PRODUCTIVE, commentaire: r() < 0.5 ? 'Trajet / dépôt' : 'Chargement matériel' })
  }
  return lignes
}

function verifierBaseLocale() {
  const url = process.env.DATABASE_URL ?? ''
  if (process.env.NODE_ENV === 'production' || !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(url))
    throw new Error('Données de test refusées : la base n’est pas locale (DATABASE_URL doit pointer sur localhost ou 127.0.0.1)')
}

async function nettoyer() {
  const interventions = await prisma.intervention.deleteMany({ where: { numero: { startsWith: 'INT26-T' } } })
  const chantiers = await prisma.chantier.deleteMany({ where: { numero: { in: CHANTIERS.map((c) => c.numero) } } })
  console.log(`Retirés : ${interventions.count} interventions et ${chantiers.count} chantiers de test`)
  const devis = await prisma.devis.deleteMany({ where: { numero: { startsWith: 'DGD26-T' } } })
  const techniciens = await prisma.intervenant.deleteMany({ where: { nom: { endsWith: '(test)' } } })
  const comptes = await prisma.utilisateur.deleteMany({ where: { email: { endsWith: '.test@gd.local' } } })
  await prisma.client.deleteMany({ where: { nom: { endsWith: '(test)' }, devis: { none: {} }, interventions: { none: {} }, chantiers: { none: {} } } })
  console.log(`Retirés : ${techniciens.count} techniciens, ${devis.count} devis, ${comptes.count} comptes de test`)
}

async function creer() {
  for (const t of TECHNICIENS) await prisma.intervenant.upsert({ where: { nom: t.nom }, create: t, update: t })

  const passwordHash = await hashPassword(MOT_DE_PASSE)
  for (const c of COMPTES)
    await prisma.utilisateur.upsert({
      where: { email: c.email },
      create: { ...c, passwordHash, actif: true, choixMotDePasse: false },
      // Pages remises sur celles du rôle à chaque lancement
      update: { passwordHash, actif: true, role: c.role, pages: Prisma.DbNull },
    })

  // Devis rattachés aux premiers clients de la base
  const clients = await prisma.client.findMany({ take: DEVIS.length, orderBy: { nom: 'asc' }, select: { id: true } })
  if (!clients.length) console.warn('Aucun client : devis de test non créés (importez d’abord la bibliothèque clients)')
  else
    for (const [k, d] of DEVIS.entries()) {
      const data = { ...d, clientId: clients[k % clients.length].id, commentaires: '', statutADCI: StatutADCI.VALIDE, planification: Planification.A_PLANIFIER }
      await prisma.devis.upsert({ where: { numero: d.numero }, create: data, update: data })
    }

  await fichesTechniciens()

  console.log(`Prêt : ${TECHNICIENS.length} techniciens et sous-traitants, ${clients.length ? DEVIS.length : 0} devis, ${COMPTES.length} comptes de test`)
  console.log(`Comptes : ${COMPTES.map((c) => `${c.email} (${c.role})`).join(', ')} — mot de passe : voir prisma/donnees-test.ts (ou TEST_PASSWORD)`)
}

/** Chantiers de test : gros et petits, avec équipe, heures, budget et plage (jours relatifs à aujourd'hui) */
const CHANTIERS: {
  numero: string
  type: TypeChantier
  designation: string
  chef: string
  equipe: string[]
  heures: number
  budget: number
  debut: number
  fin: number
  validation: ValidationIntervention
  montant: number
}[] = [
  { numero: 'CHT26-T001', type: TypeChantier.GROS, designation: 'Réfection complète de la couverture zinc – bâtiment A (test)', chef: 'Karim BENALI (test)', equipe: ['Lucas MARTIN (test)', 'Samir HADDAD (test)'], heures: 420, budget: 38_000, debut: -20, fin: 25, validation: ValidationIntervention.VALIDEE, montant: 64_500 },
  { numero: 'CHT26-T002', type: TypeChantier.GROS, designation: 'Ravalement des façades sur cour (test)', chef: 'Jean DUPUIS (test)', equipe: ['Toitures Express (test)', 'Kevin LEROY (test)'], heures: 300, budget: 27_000, debut: 10, fin: 55, validation: ValidationIntervention.A_VALIDER, montant: 48_000 },
  { numero: 'CHTP26-T001', type: TypeChantier.PETIT, designation: 'Remplacement du chauffe-eau et des robinets (test)', chef: 'Moussa DIALLO (test)', equipe: ['Ibrahim KONE (test)'], heures: 16, budget: 1_800, debut: 2, fin: 3, validation: ValidationIntervention.VALIDEE, montant: 2_950 },
  { numero: 'CHTP26-T002', type: TypeChantier.PETIT, designation: 'Reprise d’étanchéité d’un balcon (test)', chef: 'Lucas MARTIN (test)', equipe: ['Étanch’Pro (test)'], heures: 24, budget: 2_600, debut: -6, fin: -4, validation: ValidationIntervention.VALIDEE, montant: 4_100 },
]

/**
 * Grille budgétaire d'un chantier de test, cohérente avec le coût de l'équipe :
 * main d'œuvre (internes), intérimaires et sous-traitance au coût horaire de chacun, heures partagées à parts égales ;
 * fournitures, matériels, locations et frais en pourcentage du marché ; réalisé réparti sur les mois écoulés.
 */
async function budgetFictif(c: (typeof CHANTIERS)[number], noms: string[]): Promise<BudgetChantier> {
  const membres = await prisma.intervenant.findMany({ where: { nom: { in: noms } } })
  const part = c.heures / Math.max(1, membres.length)
  const etude: Valeurs = { marche: c.montant }
  const ajoute = (v: Valeurs, k: keyof Valeurs, n: number) => (v[k] = Math.round(((v[k] ?? 0) + n) * 100) / 100)
  for (const t of membres) {
    const contrat: ContratTechnicien = {
      contrat: t.contrat, categorieSalarie: t.categorieSalarie, qualification: t.qualification, qualificationComplement: t.qualificationComplement, nature: t.nature,
      modeTarif: (MODES_TARIF as readonly string[]).includes(t.modeTarif) ? (t.modeTarif as ContratTechnicien['modeTarif']) : 'Horaire',
      tauxBrut: t.tauxBrut && Number(t.tauxBrut), coefCharge: t.coefCharge && Number(t.coefCharge), prixVente: null,
      panier: t.panier && Number(t.panier), panierComplementaire: t.panierComplementaire && Number(t.panierComplementaire), transport: t.transport && Number(t.transport),
    }
    const cout = (coutHoraire(contrat, Number(t.heuresHebdo)) ?? 0) * part
    if (t.type === TypeIntervenant.SOUS_TRAITANT) ajoute(etude, 'sousTraitances', cout)
    else if (t.contrat === 'Intérim') (ajoute(etude, 'heuresINT', part), ajoute(etude, 'interimaires', cout))
    else (ajoute(etude, 'heuresMO', part), ajoute(etude, 'mainOeuvre', cout))
  }
  ajoute(etude, 'fournitures', c.montant * 0.22)
  ajoute(etude, 'materiels', c.montant * 0.03)
  if (c.type === TypeChantier.GROS) ajoute(etude, 'locations', c.montant * 0.04) // échafaudage, nacelle
  ajoute(etude, 'autresFrais', c.montant * 0.01)
  if (c.type === TypeChantier.GROS) ajoute(etude, 'retenues', c.montant * 0.05) // retenue de garantie

  // Un avenant sur le premier gros chantier (travaux supplémentaires)
  const avenants: Valeurs = c.numero === 'CHT26-T001' ? { marche: 3_500, fournitures: 1_150, mainOeuvre: 900, heuresMO: 28 } : {}

  // Avancement : part de la plage écoulée
  const avancement = c.debut >= 0 ? 0 : Math.min(1, -c.debut / Math.max(1, c.fin - c.debut))
  const engagement: Valeurs = avancement > 0 ? { fournitures: Math.round((etude.fournitures ?? 0) * 0.9), locations: etude.locations ?? 0 } : {}
  const realise: Record<string, Valeurs> = {}
  if (avancement > 0) {
    const mois: string[] = []
    for (let d = dans(c.debut); d <= (c.fin < 0 ? dans(c.fin) : aujourdhui); d = new Date(d.getTime() + 7 * JOUR)) if (!mois.includes(iso(d).slice(0, 7))) mois.push(iso(d).slice(0, 7))
    const derive = c.numero === 'CHTP26-T002' ? 1.12 : 0.97 // un petit chantier qui dépasse, les autres un peu sous le budget
    for (const [i, m] of mois.entries()) {
      const v: Valeurs = {}
      for (const k of ['heuresMO', 'heuresINT', 'mainOeuvre', 'interimaires', 'fournitures', 'materiels', 'locations', 'autresFrais', 'sousTraitances'] as const)
        if (etude[k]) v[k] = Math.round(((etude[k] ?? 0) + (avenants[k] ?? 0)) * avancement * derive * (i === 0 && mois.length > 1 ? 0.4 : 1) / (mois.length > 1 ? mois.length - 0.6 : 1) * 100) / 100
      // Chiffre d'affaires : situations facturées au fil de l'avancement
      v.marche = Math.round((c.montant + (avenants.marche ?? 0)) * avancement / mois.length * 100) / 100
      realise[m] = v
    }
  }
  return { avancement: Math.round(avancement * 100) / 100, etude, avenants, engagement, realise }
}

/** Fiches complètes des techniciens internes : informations, habilitations, commentaires, interventions et heures. */
async function fichesTechniciens() {
  const direction = await prisma.utilisateur.findUniqueOrThrow({ where: { email: 'direction.test@gd.local' } })
  const conducteur = await prisma.utilisateur.findUniqueOrThrow({ where: { email: 'conducteur.test@gd.local' } })
  const client =
    (await prisma.client.findFirst({ orderBy: { nom: 'asc' }, select: { id: true } })) ??
    (await prisma.client.create({ data: { nom: 'Syndic Exemple (test)' }, select: { id: true } }))

  let graine = 1
  let nbHeures = 0
  let nbInterventions = 0
  for (const [nom, { habilitations, productivite, ...fiche }] of Object.entries(FICHES)) {
    const t = await prisma.intervenant.update({ where: { nom }, data: fiche })
    // Relançable : on remplace habilitations, commentaires et heures du technicien
    await prisma.habilitationTechnicien.deleteMany({ where: { intervenantId: t.id } })
    await prisma.commentaireTechnicien.deleteMany({ where: { intervenantId: t.id } })
    await prisma.heureTechnicien.deleteMany({ where: { intervenantId: t.id } })
    await prisma.habilitationTechnicien.createMany({
      data: habilitations.map(([libelle, obtention, expiration]) => ({
        intervenantId: t.id,
        libelle,
        dateObtention: obtention === null ? null : dans(obtention),
        dateExpiration: expiration === null ? null : dans(expiration),
      })),
    })
    const r = hasard(graine * 97)
    for (const [k, [theme, texte]] of COMMENTAIRES.entries()) {
      if (r() < 0.3) continue
      const auteur = k % 2 ? direction : conducteur
      await prisma.commentaireTechnicien.create({
        data: { intervenantId: t.id, theme, texte, auteurId: auteur.id, auteurNom: `${auteur.prenom} ${auteur.nom}`, createdAt: dans(-20 - k * 37) },
      })
    }
    const heures = heuresFictives(t.id, productivite, t.dateEntree ?? new Date('2020-01-01T00:00:00Z'), graine * 7919, { saisie: conducteur.id, valide: direction.id })
    for (let i = 0; i < heures.length; i += 500) await prisma.heureTechnicien.createMany({ data: heures.slice(i, i + 500) })
    nbHeures += heures.length

    // Interventions planifiées (heures prévues) : 2 à 4 par mois sur l'année en cours et l'année dernière, jusqu'à 1 mois à venir
    for (let m = -23; m <= 1; m++) {
      const parMois = 2 + Math.floor(r() * 3)
      for (let n = 0; n < parMois; n++) {
        const d = new Date(Date.UTC(aujourdhui.getUTCFullYear(), aujourdhui.getUTCMonth() + m, 3 + Math.floor(r() * 24)))
        if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
        const numero = `INT26-T${String(graine).padStart(2, '0')}${String(nbInterventions).padStart(4, '0')}`
        const data = {
          numero,
          categorie: Categorie.COUVERTURE,
          clientId: client.id,
          adresse: `${10 + Math.floor(r() * 90)} rue de l’Exemple, 75011 PARIS`,
          descriptif: 'Intervention fictive (test)',
          commentaires: '',
          technicienId: t.id,
          heuresPrevues: [4, 7, 7, 14, 21][Math.floor(r() * 5)],
          datePassage: d,
          planification: Planification.PLANIFIE,
        }
        await prisma.intervention.upsert({ where: { numero }, create: data, update: data })
        nbInterventions++
      }
    }
    graine++
  }
  // Chantiers gros et petits avec leur équipe
  const parNom = new Map((await prisma.intervenant.findMany({ select: { id: true, nom: true } })).map((t) => [t.nom, t.id]))
  for (const c of CHANTIERS) {
    const data = {
      type: c.type,
      designation: c.designation,
      devisNumeros: [],
      adresse: '24 rue de l’Exemple, 75011 PARIS',
      clientId: client.id,
      categorie: c.designation.includes('chauffe-eau') ? Categorie.PLOMBERIE : c.designation.includes('étanchéité') ? Categorie.ETANCHEITE : c.designation.includes('Ravalement') ? Categorie.RAVALEMENT_PEINTURE : Categorie.COUVERTURE,
      equipes: '',
      statut: c.fin < 0 ? StatutChantier.TERMINE : c.debut <= 0 ? StatutChantier.EN_COURS : StatutChantier.A_VENIR,
      dateDebut: dans(c.debut),
      dateFin: dans(c.fin),
      montantMarcheHT: c.montant,
      technicienId: parNom.get(c.chef) ?? null,
      heuresPrevues: c.heures,
      budgetAlloue: c.budget,
      validation: c.validation,
      valideParId: c.validation === ValidationIntervention.VALIDEE ? direction.id : null,
      valideLe: c.validation === ValidationIntervention.VALIDEE ? dans(c.debut - 3) : null,
    }
    const equipe = c.equipe.map((n) => ({ id: parNom.get(n)! })).filter((e) => e.id)
    const budget = await budgetFictif(c, [c.chef, ...c.equipe])
    Object.assign(data, syntheseBudget(budget), { budget: budget as unknown as Prisma.InputJsonValue })
    await prisma.chantier.upsert({
      where: { numero: c.numero },
      create: { numero: c.numero, ...data, equipe: { connect: equipe } },
      update: { ...data, equipe: { set: equipe } },
    })
  }

  console.log(`Fiches techniciens : ${Object.keys(FICHES).length} fiches, ${nbHeures} lignes d’heures, ${nbInterventions} interventions planifiées, ${CHANTIERS.length} chantiers (aujourd’hui ${iso(aujourdhui)})`)
}

verifierBaseLocale()
await (process.argv.includes('--nettoyer') ? nettoyer() : creer())
await prisma.$disconnect()
