// Mails de la préparation des travaux : fiche de mission (équipe interne ou sous-traitant) et bon de commande de
// matériaux (fournisseur). Texte et HTML viennent du même contenu ; l'aperçu de GKF montre exactement ce qui part.
// Jamais dans ces mails : codes d'accès, remarques internes, déboursé ; aucun prix pour les techniciens.

export interface Bloc {
  titre?: string
  /** Paragraphes (une ligne vide les sépare dans le texte) */
  lignes: string[]
  /** Encadré mis en avant (ex. numéro de bon à reporter sur la facture) */
  important?: boolean
  /** Tableau : en-têtes puis lignes */
  tableau?: { entetes: string[]; lignes: string[][] }
}

export interface Contenu {
  objet: string
  blocs: Bloc[]
  signature: { html: string; texte: string }
}

const e = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function enTexte(c: Contenu) {
  const blocs = c.blocs.map((b) => {
    const t = [...(b.titre ? [b.titre.toUpperCase()] : []), ...b.lignes]
    if (b.tableau) t.push(...b.tableau.lignes.map((l) => `- ${l.join(' · ')}`))
    return t.join('\n')
  })
  return [...blocs, c.signature.texte].join('\n\n')
}

export function enHtml(c: Contenu) {
  const bloc = (b: Bloc) => {
    const titre = b.titre ? `<h3 style="margin:18px 0 6px;font-size:15px;color:#0f766e">${e(b.titre)}</h3>` : ''
    const lignes = b.lignes.map((l) => `<p style="margin:0 0 8px">${e(l).replace(/\n/g, '<br>')}</p>`).join('')
    const tableau = b.tableau
      ? `<table style="border-collapse:collapse;margin:6px 0 8px;font-size:14px"><tr>${b.tableau.entetes.map((h) => `<th style="text-align:left;padding:4px 12px 4px 0;border-bottom:1px solid #cbd5e1;color:#475569">${e(h)}</th>`).join('')}</tr>${b.tableau.lignes
          .map((l) => `<tr>${l.map((x) => `<td style="padding:4px 12px 4px 0;border-bottom:1px solid #e2e8f0">${e(x)}</td>`).join('')}</tr>`)
          .join('')}</table>`
      : ''
    const contenu = `${titre}${lignes}${tableau}`
    return b.important ? `<div style="margin:12px 0;padding:10px 12px;background:#ecfdf5;border-left:3px solid #0f766e">${contenu}</div>` : contenu
  }
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45;color:#1e293b">${c.blocs.map(bloc).join('')}<div style="margin-top:18px">${c.signature.html}</div></div>`
}

const jour = (d: Date | null) => (d ? d.toISOString().slice(0, 10).split('-').reverse().join('/') : null)
/** « 08:00 » → « 8 h », « 13:30 » → « 13 h 30 » */
const heureFr = (h: string) => {
  const [hh, mm] = h.split(':')
  return `${Number(hh)} h${mm && mm !== '00' ? ` ${mm}` : ''}`
}
const nb = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 2 })

export interface DonneesMission {
  sousTraitance: boolean
  numero: string
  adresse: string
  client: string
  activite: string
  dateDebut: Date | null
  dateFin: Date | null
  heureRdv: string | null
  descriptif: string | null
  specificites: string | null
  moyens: string[]
  // Équipe interne
  chef: string | null
  membres: string[]
  dureeJours: number | null
  heuresParJour: number | null
  materiaux: string | null
  contactSite: string | null
  telephoneSite: string | null
  accesTexte: string | null
  parcours: { repere: string; mode: string }[]
  // Sous-traitance
  bonAdci: string | null
  forfaitHT: number | null
  repartitionFournitures: string | null
  version: number
  /** Photos jointes, dans l'ordre, avec leur commentaire */
  photos: { nom: string; commentaire: string | null }[]
}

export function objetMission(d: DonneesMission) {
  return d.sousTraitance ? `${d.numero} · ${d.adresse} · Commande ${d.bonAdci ?? ''} · V${d.version}` : `${d.numero} · ${d.adresse} · Mission`
}

export function contenuMission(d: DonneesMission, signature: Contenu['signature']): Contenu {
  const quand = [
    d.dateDebut ? (d.dateFin && d.dateFin.getTime() !== d.dateDebut.getTime() ? `Du ${jour(d.dateDebut)} au ${jour(d.dateFin)}` : `Le ${jour(d.dateDebut)}`) : null,
    d.heureRdv ? `RDV ${heureFr(d.heureRdv)}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const blocs: Bloc[] = [
    { lignes: ['Bonjour,', d.sousTraitance ? 'Nous vous confirmons la commande suivante.' : 'Voici votre prochaine mission.'] },
    { titre: d.adresse, lignes: [`${d.client} · ${d.activite}`, ...(quand ? [quand] : [])] },
    { titre: 'Travaux à réaliser', lignes: [d.descriptif ?? '—'] },
  ]
  if (d.specificites?.trim()) blocs.push({ titre: 'Particularités', lignes: [d.specificites] })
  blocs.push({ titre: 'Moyens', lignes: [d.moyens.length ? d.moyens.join(' · ') : 'Aucun moyen spécifique indiqué'] })
  if (d.sousTraitance) {
    blocs.push({
      important: true,
      lignes: [
        `Merci de faire figurer le numéro de bon de commande ${d.bonAdci ?? ''} sur votre facture.`,
        `Forfait ${d.forfaitHT != null ? `${nb(d.forfaitHT)} € HT` : '—'}${d.dureeJours ? ` · ${nb(d.dureeJours)} jour${d.dureeJours > 1 ? 's' : ''} estimé${d.dureeJours > 1 ? 's' : ''}` : ''}`,
      ],
    })
    if (d.repartitionFournitures?.trim()) blocs.push({ titre: 'Répartition des fournitures', lignes: [d.repartitionFournitures] })
  } else {
    blocs.push({
      titre: `Équipe${d.chef ? ` · ${d.chef} (responsable)` : ''}`,
      lignes: [
        ...(d.membres.length ? [d.membres.join(' · ')] : []),
        ...(d.dureeJours ? [`${nb(d.dureeJours)} jour${d.dureeJours > 1 ? 's' : ''}${d.heuresParJour ? ` · ${nb(d.heuresParJour)} h par personne et par jour` : ''}`] : []),
      ],
    })
    if (d.materiaux?.trim()) blocs.push({ titre: 'Matériaux à prendre', lignes: [d.materiaux] })
  }
  const contact = [d.contactSite, d.telephoneSite].filter(Boolean).join(' · ')
  if (contact || d.accesTexte?.trim() || d.parcours.length)
    blocs.push({
      titre: 'Accès sur place',
      lignes: [
        ...(contact ? [contact] : []),
        ...(d.accesTexte?.trim() ? [d.accesTexte] : []),
        ...(d.parcours.length ? [d.parcours.map((x, i) => `${i + 1}. ${[x.repere, x.mode].filter(Boolean).join(' : ')}`).join('\n')] : []),
        'Les codes d’accès ne sont jamais envoyés par mail : demandez-les au bureau.',
      ],
    })
  if (d.photos.length)
    blocs.push({
      titre: `Photos jointes · ${d.photos.length}`,
      lignes: d.photos.map((p, i) => `${i + 1}. ${p.commentaire?.trim() || p.nom}`),
    })
  if (d.sousTraitance) blocs.push({ lignes: ['Merci de nous confirmer votre acceptation ou votre refus en répondant à ce mail.'] })
  return { objet: objetMission(d), blocs, signature }
}

export interface DonneesBon {
  numeroChantier: string
  adresseChantier: string
  bonAdci: string | null
  modeRemise: string
  lieu: string | null
  equipe: string | null
  creneau: string | null
  dateSouhaitee: Date | null
  contactLogistique: string | null
  lignes: { article: string; quantite: number | null; unite: string }[]
}

export function contenuBon(d: DonneesBon, signature: Contenu['signature']): Contenu {
  return {
    objet: `Bon de commande ${d.bonAdci ?? ''} · chantier ${d.numeroChantier}`,
    blocs: [
      { lignes: ['Bonjour,', 'Merci de bien vouloir préparer la commande suivante.'] },
      { important: true, lignes: [`Bon de commande n° ${d.bonAdci ?? ''} : à rappeler sur le bon de livraison et sur la facture.`] },
      {
        titre: d.modeRemise,
        lignes: [
          [jour(d.dateSouhaitee), d.creneau].filter(Boolean).join(' · '),
          `${d.modeRemise === 'Livraison au chantier' ? 'Adresse de livraison' : 'Lieu de retrait'} : ${d.lieu ?? '—'}`,
          `${d.modeRemise === 'Livraison au chantier' ? 'Réception' : 'Enlèvement'} : ${d.equipe ?? '—'}`,
          `Contact GD : ${d.contactLogistique ?? '—'}`,
          `Chantier ${d.numeroChantier} · ${d.adresseChantier}`,
        ].filter(Boolean),
      },
      {
        titre: 'Articles',
        lignes: [],
        tableau: { entetes: ['Article et référence', 'Quantité', 'Unité'], lignes: d.lignes.map((l) => [l.article, l.quantite != null ? nb(l.quantite) : '', l.unite]) },
      },
      { lignes: ['Merci de nous confirmer la disponibilité et le créneau en répondant à ce mail.'] },
    ],
    signature,
  }
}
