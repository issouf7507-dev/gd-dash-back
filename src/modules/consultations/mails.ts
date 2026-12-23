// Mails des consultations fournisseurs : demande de prix (un mail par fournisseur, sans rien des autres offres)
// et commande au fournisseur retenu. Même rendu texte et HTML que les mails de la préparation des travaux.
import type { Contenu } from '../preparations/mails.ts'

const jour = (d: Date | null) => (d ? d.toISOString().slice(0, 10).split('-').reverse().join('/') : null)
const nb = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 3 })
const euros = (n: number) => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })

export interface DonneesDemande {
  numero: string
  objet: string
  chantier: string | null
  adresseLivraison: string | null
  dateLivraison: Date | null
  dateReponse: Date | null
  remarques: string | null
  lignes: { type: 'article' | 'texte'; designation: string; reference: string | null; quantite: number | null; unite: string | null }[]
}

export function contenuDemande(d: DonneesDemande, signature: Contenu['signature']): Contenu {
  return {
    objet: `Demande de prix ${d.numero} · ${d.objet}`,
    blocs: [
      { lignes: ['Bonjour,', 'Nous vous consultons pour la fourniture ci-dessous.'] },
      {
        important: true,
        lignes: [
          `${d.dateReponse ? `Merci de nous adresser votre meilleure offre avant le ${jour(d.dateReponse)}` : 'Merci de nous adresser votre meilleure offre'}, en rappelant la référence ${d.numero}.`,
        ],
      },
      {
        titre: 'Livraison',
        lignes: [
          d.chantier ? `Chantier : ${d.chantier}` : '',
          `Adresse de livraison : ${d.adresseLivraison ?? 'à préciser'}`,
          d.dateLivraison ? `Livraison souhaitée le ${jour(d.dateLivraison)}` : '',
        ].filter(Boolean),
      },
      {
        titre: 'Articles',
        lignes: [],
        tableau: {
          entetes: ['Désignation', 'Référence', 'Quantité', 'Unité'],
          lignes: d.lignes.map((l) => (l.type === 'texte' ? [l.designation, '', '', ''] : [l.designation, l.reference ?? '', l.quantite != null ? nb(l.quantite) : '', l.unite ?? ''])),
        },
      },
      ...(d.remarques ? [{ titre: 'Remarques', lignes: [d.remarques] }] : []),
      { lignes: ['Merci d’indiquer les prix unitaires HT, les frais de port et le délai de livraison, en répondant à ce mail.'] },
    ],
    signature,
  }
}

export interface DonneesCommande {
  numero: string
  consultation: string
  objet: string
  chantier: string | null
  adresseLivraison: string | null
  dateLivraison: Date | null
  lignes: { designation: string; reference: string | null; quantite: number | null; unite: string | null; prixUnitaire: number; totalHT: number }[]
  montantHT: number
  fraisPort: number
}

export function contenuCommande(d: DonneesCommande, signature: Contenu['signature']): Contenu {
  return {
    objet: `Commande ${d.numero} · ${d.objet}`,
    blocs: [
      { lignes: ['Bonjour,', `Suite à votre offre pour notre consultation ${d.consultation}, nous vous passons la commande suivante.`] },
      { important: true, lignes: [`Commande n° ${d.numero} : à rappeler sur le bon de livraison et sur la facture.`] },
      {
        titre: 'Livraison',
        lignes: [
          d.chantier ? `Chantier : ${d.chantier}` : '',
          `Adresse de livraison : ${d.adresseLivraison ?? 'à préciser'}`,
          d.dateLivraison ? `Livraison souhaitée le ${jour(d.dateLivraison)}` : '',
        ].filter(Boolean),
      },
      {
        titre: 'Articles',
        lignes: [],
        tableau: {
          entetes: ['Désignation', 'Référence', 'Quantité', 'Unité', 'PU HT', 'Total HT'],
          lignes: d.lignes.map((l) => [l.designation, l.reference ?? '', l.quantite != null ? nb(l.quantite) : '', l.unite ?? '', euros(l.prixUnitaire), euros(l.totalHT)]),
        },
      },
      {
        lignes: [
          [`Total articles : ${euros(d.montantHT)} HT`, d.fraisPort ? `Frais de port : ${euros(d.fraisPort)} HT` : '', `Total de la commande : ${euros(d.montantHT + d.fraisPort)} HT`]
            .filter(Boolean)
            .join('\n'),
        ],
      },
      { lignes: ['Merci de nous confirmer la commande et la date de livraison en répondant à ce mail.'] },
    ],
    signature,
  }
}
