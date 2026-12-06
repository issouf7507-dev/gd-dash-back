// Contenu des événements Google Agenda : une intervention (jour de passage) ou un chantier (sa plage), en journée entière.
// Jamais de montant ni de budget : un agenda se partage facilement et Google en garde une copie.
import { createHash } from 'node:crypto'

export type SourceAgenda = 'intervention' | 'chantier'

/** Événement tel qu'envoyé à l'API Google Agenda (ressource Events) */
export interface EvenementGoogle {
  id: string
  summary: string
  location: string
  description: string
  start: { date: string }
  end: { date: string }
  status: 'confirmed'
  /** N'occupe pas l'agenda (« disponible ») : ce sont des repères, pas des réunions */
  transparency: 'transparent'
  colorId: string
  source: { title: string; url: string }
  extendedProperties: { private: { gd: SourceAgenda; gdId: string } }
}

/**
 * Identifiant Google stable, dérivé de l'id GD : Google n'accepte que les caractères a–v et 0–9 (base32hex),
 * on prend donc l'hexadécimal de l'id, préfixé par la source. Le même enregistrement donne toujours le même événement.
 */
export const idEvenement = (source: SourceAgenda, id: string) => `${source === 'intervention' ? 'gdi' : 'gdc'}${Buffer.from(id, 'utf8').toString('hex')}`

const iso = (d: Date) => d.toISOString().slice(0, 10)
/** Fin d'un événement « journée entière » : le lendemain (la date de fin est exclue chez Google) */
const lendemain = (d: Date) => iso(new Date(d.getTime() + 86_400_000))

const adresse = (x: { adresse: string; codePostal: string | null; ville: string | null }) =>
  [x.adresse, [x.codePostal, x.ville].filter(Boolean).join(' ')].filter(Boolean).join(', ')

const lignes = (l: (string | null | false | undefined)[]) => l.filter(Boolean).join('\n')

export interface InterventionAgenda {
  id: string
  numero: string
  categorie: string
  planification: string
  validation: string
  datePassage: Date
  adresse: string
  codePostal: string | null
  ville: string | null
  descriptif: string
  commentaires: string
  numeroDevis: string | null
  client: string
  technicien: string | null
  equipe: string[]
}

export function evenementIntervention(i: InterventionAgenda, appUrl: string): EvenementGoogle {
  const lien = `${appUrl}/interventions/${i.id}`
  const etat = i.validation === 'Validée' ? '' : ` (${i.validation.toLowerCase()})`
  return {
    id: idEvenement('intervention', i.id),
    summary: `${i.numero} · ${i.client} · ${i.categorie}${etat}`,
    location: adresse(i),
    description: lignes([
      i.descriptif.trim(),
      '',
      `Client : ${i.client}`,
      `Catégorie : ${i.categorie}`,
      `Technicien : ${i.technicien ?? 'non assigné'}`,
      i.equipe.length > 0 && `Équipe : ${i.equipe.join(', ')}`,
      i.numeroDevis && `Devis : ${i.numeroDevis}`,
      `Planification : ${i.planification} · validation : ${i.validation}`,
      i.commentaires.trim() && `Commentaires : ${i.commentaires.trim()}`,
      '',
      `Fiche : ${lien}`,
    ]),
    start: { date: iso(i.datePassage) },
    end: { date: lendemain(i.datePassage) },
    status: 'confirmed',
    transparency: 'transparent',
    colorId: '6',
    source: { title: `GD Gest · ${i.numero}`, url: lien },
    extendedProperties: { private: { gd: 'intervention', gdId: i.id } },
  }
}

export interface ChantierAgenda {
  id: string
  numero: string
  type: string
  designation: string | null
  categorie: string
  statut: string
  validation: string
  dateDebut: Date
  dateFin: Date | null
  adresse: string
  codePostal: string | null
  ville: string | null
  devisNumeros: string[]
  client: string
  chef: string | null
  equipe: string[]
}

export function evenementChantier(c: ChantierAgenda, appUrl: string): EvenementGoogle {
  const lien = `${appUrl}/chantiers/${c.id}`
  const fin = c.dateFin && c.dateFin > c.dateDebut ? c.dateFin : c.dateDebut
  const etat = c.validation === 'Validée' ? '' : ` (${c.validation.toLowerCase()})`
  return {
    id: idEvenement('chantier', c.id),
    summary: `${c.numero} · ${c.client}${c.designation ? ` · ${c.designation}` : ''}${etat}`.slice(0, 250),
    location: adresse(c),
    description: lignes([
      c.designation,
      '',
      `${c.type} · ${c.categorie} · ${c.statut}`,
      `Client : ${c.client}`,
      `Chef d’équipe : ${c.chef ?? 'non désigné'}`,
      c.equipe.length > 0 && `Équipe : ${c.equipe.join(', ')}`,
      c.devisNumeros.length > 0 && `Devis : ${c.devisNumeros.join(', ')}`,
      `Validation : ${c.validation}`,
      '',
      `Fiche : ${lien}`,
    ]),
    start: { date: iso(c.dateDebut) },
    end: { date: lendemain(fin) },
    status: 'confirmed',
    transparency: 'transparent',
    colorId: c.type === 'Petit chantier' ? '7' : '10',
    source: { title: `GD Gest · ${c.numero}`, url: lien },
    extendedProperties: { private: { gd: 'chantier', gdId: c.id } },
  }
}

/** Empreinte du contenu (et de l'agenda cible) : rien n'est renvoyé à Google tant qu'elle ne change pas */
export const empreinte = (agendaId: string, e: EvenementGoogle) => createHash('sha256').update(agendaId).update(JSON.stringify(e)).digest('hex')
