// Données de test de l'appli terrain pour le technicien « Kevin LEROY (test) » (base de développement uniquement).
// Tout est préfixé TEST-KL : `npx tsx --env-file=.env scripts/donnees-test-kevin.mts` crée (après avoir effacé
// l'ancien jeu), `… clean` efface. Le code PIN de Kevin n'est pas modifié.
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Categorie, NatureHeure, Planification, TypeClient, TypeIntervention } from '../src/generated/prisma/client.ts'
import { chiffrer } from '../src/lib/chiffrement.ts'
import { prisma } from '../src/lib/prisma.ts'
import { dossierPieces } from '../src/modules/interventions/pieces.ts'
import { effacerMedias } from '../src/modules/terrain/routes.ts'
import { cleImmeuble } from '@gd/shared/immeubles'
import { texteRapportTerrain } from '@gd/shared/terrain'

if (process.env.NODE_ENV === 'production' || !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? '')) throw new Error('Base locale uniquement')

const P = 'TEST-KL'
const auj = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date())
const jour = (n: number) => new Date(Date.parse(`${auj}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const date = (n: number) => new Date(`${jour(n)}T00:00:00Z`)
const a = (n: number, h: string) => new Date(`${jour(n)}T${h}:00+01:00`)

const kevin = await prisma.intervenant.findFirst({ where: { nom: 'Kevin LEROY (test)' } })
if (!kevin) throw new Error('Technicien « Kevin LEROY (test) » introuvable')

async function effacer() {
  const m = await prisma.mediaTerrain.findMany({ where: { intervention: { numero: { startsWith: P } } }, select: { fichier: true } })
  await effacerMedias(m.map((x) => x.fichier))
  await prisma.notification.deleteMany({ where: { OR: [{ titre: { contains: P } }, { texte: { contains: P } }] } })
  await prisma.heureTechnicien.deleteMany({ where: { OR: [{ commentaire: { startsWith: P } }, { intervention: { numero: { startsWith: P } } }, { chantier: { numero: { startsWith: P } } }] } })
  await prisma.rapportPhoto.deleteMany({ where: { intervention: { numero: { startsWith: P } } } })
  await prisma.devis.deleteMany({ where: { interventionOrigine: { numero: { startsWith: P } } } })
  await prisma.journeeChantierTerrain.deleteMany({ where: { chantier: { numero: { startsWith: P } } } })
  await prisma.observation.deleteMany({ where: { chantier: { numero: { startsWith: P } } } }).catch(() => undefined)
  await prisma.chantier.deleteMany({ where: { numero: { startsWith: P } } })
  const n = await prisma.intervention.deleteMany({ where: { numero: { startsWith: P } } })
  await prisma.immeuble.deleteMany({ where: { nom: { startsWith: P } } })
  await prisma.intervenant.deleteMany({ where: { nom: { startsWith: `${P} ` } } })
  await prisma.client.deleteMany({ where: { nom: { startsWith: P } } })
  return n.count
}

if (process.argv[2] === 'clean') {
  console.log(`Jeu ${P} effacé (${await effacer()} interventions)`)
  await prisma.$disconnect()
  process.exit(0)
}
await effacer()

const chargeAffaires = await prisma.utilisateur.findFirst({ where: { role: 'CHARGE_AFFAIRES', actif: true }, orderBy: { createdAt: 'asc' } })
const bureau = await prisma.utilisateur.findFirst({ where: { role: 'ADCI', actif: true }, orderBy: { createdAt: 'asc' } })

// ─── Clients, immeubles, équipe ──────────────────────────────
const syndic = await prisma.client.create({ data: { nom: `${P} SYNDIC FONCIA TEST`, type: TypeClient.SYNDIC, delaiPaiementJours: 30, chargeAffairesId: chargeAffaires?.id } })
const particulier = await prisma.client.create({ data: { nom: `${P} M. DURAND (particulier)`, type: TypeClient.PARTICULIER, delaiPaiementJours: 0, chargeAffairesId: chargeAffaires?.id } })

const imm = (adresse: string, codePostal: string, ville: string, lat: number, lng: number, codes: string | null, gardien: string | null, toiture: string | null, clientId: string) =>
  prisma.immeuble.create({
    data: { cle: cleImmeuble(adresse, codePostal)!, nom: `${P} ${adresse}`, adresse, codePostal, ville, latitude: lat, longitude: lng, codesAcces: codes ? chiffrer(codes) : null, gardien, accesToiture: toiture, clientId },
  })
const wagram = await imm('18 avenue de Wagram', '75008', 'Paris', 48.8765, 2.2961, 'Digicode 2580A · badge chez le gardien · porte de service à gauche', 'Mme Lopes (gardienne) 06 12 34 56 78', 'Trappe palier 7e étage, échelle dans le local poubelles', syndic.id)
const turbigo = await imm('7 rue de Turbigo', '75001', 'Paris', 48.8638, 2.3477, 'Code 1934 puis interphone « Syndic »', 'M. Benali 06 98 76 54 32', 'Fenêtre de toit, 6e étage, couloir de service', syndic.id)
const vincennes = await imm('42 rue de Fontenay', '94300', 'Vincennes', 48.8475, 2.4382, null, 'M. Durand (propriétaire) 06 55 44 33 22', 'Échelle depuis le jardin', particulier.id)

const ouvrier1 = await prisma.intervenant.create({ data: { nom: `${P} Mamadou KEITA`, pseudo: 'Mamadou K.', poste: 'compagnon', specialites: ['Couverture'] } })
const ouvrier2 = await prisma.intervenant.create({ data: { nom: `${P} Lucas MARTIN`, pseudo: 'Lucas M.', poste: 'apprenti', specialites: ['Couverture'] } })

// ─── Interventions de Kevin ──────────────────────────────────
let n = 0
const inter = (o: { j: number; debut?: string; fin?: string; im: typeof wagram; client: string; descriptif: string; type?: TypeIntervention; equipe?: string[]; cat?: Categorie }) =>
  prisma.intervention.create({
    data: {
      numero: `${P}-${++n}`,
      categorie: o.cat ?? Categorie.COUVERTURE,
      typeIntervention: o.type ?? null,
      clientId: o.client,
      adresse: o.im.adresse,
      codePostal: o.im.codePostal,
      ville: o.im.ville,
      latitude: o.im.latitude,
      longitude: o.im.longitude,
      descriptif: o.descriptif,
      commentaires: '',
      technicienId: kevin.id,
      datePassage: date(o.j),
      heureDebut: o.debut ?? null,
      heureFin: o.fin ?? null,
      planification: Planification.PLANIFIE,
      immeubleId: o.im.id,
      ...(o.equipe ? { equipe: { connect: o.equipe.map((id) => ({ id })) } } : {}),
    },
  })

// Passage précédent au même immeuble (historique sur la fiche)
await prisma.intervention.create({
  data: { numero: `${P}-0`, categorie: Categorie.COUVERTURE, clientId: syndic.id, adresse: wagram.adresse, codePostal: '75008', ville: 'Paris', descriptif: 'Remplacement de 6 ardoises', commentaires: '', datePassage: date(-40), planification: Planification.PLANIFIE, immeubleId: wagram.id },
})

// 1. Aujourd'hui matin : parcours complet (pointage, photos + annotations, matériel, devis à faire, signature, clôture)
const i1 = await inter({ j: 0, debut: '08:30', fin: '10:30', im: wagram, client: syndic.id, descriptif: 'Infiltration au plafond du 6e : vérifier le chéneau et la souche de cheminée', type: TypeIntervention.RECHERCHE_FUITE })
// Pièces jointes (bon d'intervention PDF + photo du locataire)
await mkdir(dossierPieces(), { recursive: true })
const pdf = `${randomUUID()}.pdf`
await writeFile(
  path.join(dossierPieces(), pdf),
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj 4 0 obj<</Length 88>>stream\nBT /F1 18 Tf 60 780 Td (Bon d intervention TEST-KL-1) Tj 0 -30 Td (Infiltration plafond 6e etage) Tj ET\nendstream endobj 5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
)
await prisma.pieceIntervention.create({ data: { interventionId: i1.id, nom: 'Bon d’intervention TEST-KL-1.pdf', type: 'application/pdf', taille: 600, fichier: pdf } })
const photoSrc = process.env.PHOTO_TEST ?? ''
const jpg = `${randomUUID()}.jpg`
await copyFile(photoSrc, path.join(dossierPieces(), jpg)).then(
  () => prisma.pieceIntervention.create({ data: { interventionId: i1.id, nom: 'Photo du locataire (plafond).jpg', type: 'image/jpeg', taille: 150_000, fichier: jpg } }),
  () => undefined,
)

// 2. Aujourd'hui après-midi, en équipe (Mamadou), particulier sans digicode
await inter({ j: 0, debut: '14:00', fin: '17:00', im: vincennes, client: particulier.id, descriptif: 'Gouttière décrochée côté jardin, à refixer + nettoyage', type: TypeIntervention.DEPANNAGE, equipe: [ouvrier1.id] })

// 3. Hier : clôturée depuis le téléphone mais incomplète (sans photo ni signature), le bureau a relancé Kevin
const i3 = await inter({ j: -1, debut: '09:00', fin: '11:00', im: turbigo, client: syndic.id, descriptif: 'Fuite sur verrière de la cage d’escalier', type: TypeIntervention.RECHERCHE_FUITE })
const s3 = { constat: 'Joint de la verrière fendu sur 1,20 m côté cour, traces d’eau sur le mur du 5e.', travaux: 'Joint provisoire au mastic silicone.', preconisations: 'Remplacer le joint complet de la verrière (environ 6 ml).' }
for (const [type, h] of [['ARRIVEE', '09:05'], ['DEPART', '10:40']] as const)
  await prisma.pointageTerrain.create({ data: { id: randomUUID(), intervenantId: kevin.id, interventionId: i3.id, type, horodatage: a(-1, h), latitude: 48.8638, longitude: 2.3477, precision: 15 } })
await prisma.rapportIntervention.create({
  data: {
    interventionId: i3.id,
    texteOrigine: texteRapportTerrain(s3),
    texteCorrige: texteRapportTerrain(s3),
    clotureTerrainId: randomUUID(),
    auteurTerrainId: kevin.id,
    sectionsTerrain: s3,
    issueTerrain: 'Facturable',
    arriveeTerrain: a(-1, '09:05'),
    departTerrain: a(-1, '10:40'),
    clotureTerrainLe: a(-1, '10:41'),
    recuLe: a(-1, '10:42'),
    trajetMinutes: 30,
    relanceMessage: 'Il manque les photos de la verrière et la signature du gardien. Merci de compléter depuis l’appli.',
    relanceLe: a(0, '08:00'),
    relanceParId: bureau?.id ?? null,
  },
})
await prisma.heureTechnicien.create({ data: { intervenantId: kevin.id, date: date(-1), heures: 1.5, nature: NatureHeure.PRODUCTIVE, interventionId: i3.id, commentaire: `${P} pointé ${i3.numero}` } })

// 4. Avant-hier : clôturée, rapport corrigé au bureau (version retenue visible sur le téléphone)
const i4 = await inter({ j: -2, debut: '13:30', fin: '15:30', im: wagram, client: syndic.id, descriptif: 'Entretien annuel de la toiture', type: TypeIntervention.ENTRETIEN })
const s4 = { constat: 'toiture ok globalement, mousse sur versant nord, 2 ardoise glissé', travaux: 'demoussage + remis les 2 ardoises au crochet', preconisations: 'traitement anti mousse a prevoir' }
const corrige =
  'Constat : la toiture est en bon état général. Présence de mousse sur le versant nord et deux ardoises glissées.\n\nTravaux réalisés : démoussage manuel du versant nord et repose des deux ardoises au crochet.\n\nPréconisations : prévoir un traitement anti-mousse du versant nord.'
for (const [type, h] of [['ARRIVEE', '13:35'], ['DEPART', '15:20']] as const)
  await prisma.pointageTerrain.create({ data: { id: randomUUID(), intervenantId: kevin.id, interventionId: i4.id, type, horodatage: a(-2, h), latitude: 48.8765, longitude: 2.2961, precision: 12 } })
const r4 = await prisma.rapportIntervention.create({
  data: {
    interventionId: i4.id,
    texteOrigine: texteRapportTerrain(s4),
    texteCorrige: corrige,
    version: 2,
    etat: 'CORRIGE',
    clotureTerrainId: randomUUID(),
    auteurTerrainId: kevin.id,
    sectionsTerrain: s4,
    issueTerrain: 'Facturable',
    signataire: 'Mme Lopes (gardienne)',
    signeLe: a(-2, '15:18'),
    arriveeTerrain: a(-2, '13:35'),
    departTerrain: a(-2, '15:20'),
    clotureTerrainLe: a(-2, '15:21'),
    recuLe: a(-2, '15:22'),
  },
})
await prisma.correctionRapport.create({ data: { rapportId: r4.id, version: 2, texteAvant: texteRapportTerrain(s4), texteApres: corrige, motif: 'Orthographe et style client', auteurId: bureau?.id ?? null } })
await prisma.heureTechnicien.create({ data: { intervenantId: kevin.id, date: date(-2), heures: 1.75, nature: NatureHeure.PRODUCTIVE, interventionId: i4.id, commentaire: `${P} pointé ${i4.numero}`, validee: true } })

// 5. Demain : codes affichés dès aujourd'hui (la veille)
await inter({ j: 1, debut: '08:00', fin: '12:00', im: turbigo, client: syndic.id, descriptif: 'Remplacement du joint de verrière (suite TEST-KL-3)', cat: Categorie.ETANCHEITE })
// 6. Dans 3 jours : codes pas encore visibles
await inter({ j: 3, debut: '10:00', fin: '11:30', im: wagram, client: syndic.id, descriptif: 'Constat avant devis : réfection du chéneau zinc', type: TypeIntervention.CONSTAT_AVANT_DEVIS })
// 7. Dans 5 jours : horaire pas encore fixé
await inter({ j: 5, im: vincennes, client: particulier.id, descriptif: 'Pose de deux crochets de sécurité', type: TypeIntervention.MISE_EN_SECURITE })

// ─── Chantier dont Kevin est chef d'équipe ───────────────────
await prisma.chantier.create({
  data: {
    numero: `${P}-CHT`,
    devisNumeros: [],
    adresse: '18 avenue de Wagram 75008 Paris',
    latitude: 48.8765,
    longitude: 2.2961,
    clientId: syndic.id,
    categorie: Categorie.COUVERTURE,
    equipes: '',
    statut: 'EN_COURS',
    technicienId: kevin.id,
    dateDebut: date(-3),
    dateFin: date(9),
    equipe: { connect: [{ id: ouvrier1.id }, { id: ouvrier2.id }] },
  },
})

// ─── Heures déjà pointées ce mois (« Mes heures ») ───────────
// Décalage (en jours) du lundi de cette semaine
const lundi = -((new Date(`${auj}T12:00:00Z`).getUTCDay() + 6) % 7)
for (const [j, h, sup] of [
  [lundi - 7, 8, false],
  [lundi - 6, 7.5, false],
  [lundi - 5, 9, true],
  [lundi - 4, 7, false],
] as const) {
  if (j >= -2) continue
  await prisma.heureTechnicien.create({ data: { intervenantId: kevin.id, date: date(j), heures: h, nature: NatureHeure.PRODUCTIVE, commentaire: `${P} chantier semaine précédente${sup ? ' (dépassement)' : ''}`, validee: true } })
}

console.log(`Jeu ${P} créé pour ${kevin.nom} (identifiant « ${kevin.identifiantTerrain} »), ${n + 1} interventions, 1 chantier`)
await prisma.$disconnect()
