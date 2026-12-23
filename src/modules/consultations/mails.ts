// Mails des consultations fournisseurs : demande de prix (un mail par fournisseur, sans rien des autres offres)
// (la commande au fournisseur retenu : module commandes). Même rendu texte et HTML que les mails de la préparation des travaux.
import type { Contenu } from '../preparations/mails.ts'

const jour = (d: Date | null) => (d ? d.toISOString().slice(0, 10).split('-').reverse().join('/') : null)
const nb = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 3 })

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
