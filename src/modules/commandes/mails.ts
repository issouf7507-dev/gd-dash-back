// Mails des commandes fournisseurs : la commande (imprimable depuis l'aperçu) et la relance.
// Même rendu texte et HTML que les mails de la préparation des travaux.
import { montantLigne, type LigneCommande } from '@gd/shared/commandes'
import type { Contenu } from '../preparations/mails.ts'

const jour = (d: Date | null) => (d ? d.toISOString().slice(0, 10).split('-').reverse().join('/') : null)
const nb = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 3 })
const euros = (n: number) => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })

export interface DonneesCommande {
  numero: string
  objet: string
  consultation: string | null
  chantier: string | null
  contact: string | null
  adresseLivraison: string | null
  dateLivraison: Date | null
  ouverte: boolean
  mentions: string | null
  lignes: LigneCommande[]
  montantHT: number
  fraisPort: number
}

const livraison = (d: Pick<DonneesCommande, 'chantier' | 'adresseLivraison' | 'dateLivraison'>) => ({
  titre: 'Livraison',
  lignes: [
    d.chantier ? `Chantier : ${d.chantier}` : '',
    `Adresse de livraison : ${d.adresseLivraison ?? 'à préciser'}`,
    d.dateLivraison ? `Livraison souhaitée le ${jour(d.dateLivraison)}` : '',
  ].filter(Boolean),
})

export function contenuCommande(d: DonneesCommande, signature: Contenu['signature'], renvoi = false): Contenu {
  const remise = d.lignes.some((l) => l.remise)
  return {
    objet: `Commande ${d.numero} · ${d.objet}${renvoi ? ' (modifiée)' : ''}`,
    blocs: [
      {
        lignes: [
          d.contact ? `Bonjour ${d.contact},` : 'Bonjour,',
          renvoi
            ? 'Notre commande a été modifiée : elle remplace la version envoyée précédemment.'
            : d.consultation
              ? `Suite à votre offre pour notre consultation ${d.consultation}, nous vous passons la commande suivante.`
              : 'Nous vous passons la commande suivante.',
        ],
      },
      { important: true, lignes: [`Commande n° ${d.numero} : à rappeler sur le bon de livraison et sur la facture.`] },
      ...(d.ouverte ? [{ lignes: ['Commande ouverte : les livraisons se font au fil de nos besoins, sur demande.'] }] : []),
      livraison(d),
      {
        titre: 'Articles',
        lignes: [],
        tableau: {
          entetes: ['Désignation', 'Référence', 'Quantité', 'Unité', 'PU HT', ...(remise ? ['Remise'] : []), 'Total HT'],
          lignes: d.lignes.map((l) =>
            l.type === 'texte'
              ? [l.designation, '', '', '', '', ...(remise ? [''] : []), '']
              : [
                  l.designation,
                  l.reference ?? '',
                  l.quantite != null ? nb(l.quantite) : '',
                  l.unite ?? '',
                  l.prixUnitaire != null ? euros(l.prixUnitaire) : '',
                  ...(remise ? [l.remise ? `${nb(l.remise)} %` : ''] : []),
                  euros(montantLigne(l)),
                ],
          ),
        },
      },
      {
        lignes: [
          [`Total articles : ${euros(d.montantHT)} HT`, d.fraisPort ? `Frais de port : ${euros(d.fraisPort)} HT` : '', `Total de la commande : ${euros(d.montantHT + d.fraisPort)} HT`]
            .filter(Boolean)
            .join('\n'),
        ],
      },
      ...(d.mentions ? [{ titre: 'Mentions', lignes: [d.mentions] }] : []),
      { lignes: ['Merci de nous confirmer la commande et la date de livraison en répondant à ce mail.'] },
    ],
    signature,
  }
}

export interface DonneesRelance {
  numero: string
  objet: string
  envoyeeLe: Date | null
  confirmee: boolean
  chantier: string | null
  adresseLivraison: string | null
  dateLivraison: Date | null
  /** Articles restant à livrer */
  restes: { designation: string; reference: string | null; quantite: number; unite: string | null }[]
  message: string | null
}

export function contenuRelance(d: DonneesRelance, signature: Contenu['signature']): Contenu {
  return {
    objet: `Relance · commande ${d.numero} · ${d.objet}`,
    blocs: [
      {
        lignes: [
          'Bonjour,',
          `Nous revenons vers vous au sujet de notre commande ${d.numero}${d.envoyeeLe ? ` du ${jour(d.envoyeeLe)}` : ''}.`,
          d.confirmee ? 'Merci de nous indiquer la date de livraison des articles restants.' : 'Merci de nous confirmer sa bonne prise en compte et la date de livraison.',
        ],
      },
      ...(d.message ? [{ important: true, lignes: [d.message] }] : []),
      livraison(d),
      {
        titre: 'Restant à livrer',
        lignes: [],
        tableau: { entetes: ['Désignation', 'Référence', 'Quantité', 'Unité'], lignes: d.restes.map((l) => [l.designation, l.reference ?? '', nb(l.quantite), l.unite ?? '']) },
      },
    ],
    signature,
  }
}
