// Reprise de la bibliothèque des ouvrages (Paramètres › Reprise des données) : un ouvrage absent est ajouté avec son
// sous-détail ; un ouvrage dont la fiche a changé dans le fichier est repris en entier, sauf s'il a été créé ou modifié
// dans GKF (sa version GKF est gardée). Aucun ouvrage n'est supprimé.
import { randomUUID } from 'node:crypto'
import type { ResultatImport } from '@gd/shared/types'
import type { Prisma } from '../../generated/prisma/client.ts'
import { parPaquets } from '../../lib/import-referentiel.ts'
import { prisma } from '../../lib/prisma.ts'
import { aPlat, colonnesPrix } from './ecriture.ts'
import { lireOuvrages, type OuvrageLu } from './lecture.ts'

const fiche = (o: OuvrageLu) => ({
  code: o.code,
  designation: o.designation,
  unite: o.unite,
  famille: o.famille,
  motCle: o.motCle,
  descriptif: o.descriptif,
  ...colonnesPrix(o, o.calcul),
  aVerifier: o.aVerifier,
  empreinte: o.empreinte,
})

export async function importerOuvrages(fichier: Buffer, simulation: boolean): Promise<ResultatImport> {
  const { ouvrages, erreurs, techniques } = lireOuvrages(fichier)
  const existants = new Map((await prisma.ouvrage.findMany({ select: { id: true, code: true, empreinte: true, modifieLe: true } })).map((o) => [o.code.toUpperCase(), o]))
  const creations = ouvrages.filter((o) => !existants.has(o.code.toUpperCase()))
  const changes = ouvrages.filter((o) => {
    const e = existants.get(o.code.toUpperCase())
    return e && e.empreinte !== o.empreinte
  })
  const gardes = changes.filter((o) => existants.get(o.code.toUpperCase())!.modifieLe)
  const misesAJour = changes.filter((o) => !gardes.includes(o))

  if (!simulation) {
    // Chaque paquet passe en entier ou pas du tout : jamais d'ouvrage sans son sous-détail
    await parPaquets([...creations, ...misesAJour], 100, (paquet) => {
      const nouveaux: Prisma.OuvrageCreateManyInput[] = []
      const majs: { id: string; data: Prisma.OuvrageUpdateInput }[] = []
      const niveaux: Prisma.OuvrageLigneCreateManyInput[][] = []
      for (const o of paquet) {
        const e = existants.get(o.code.toUpperCase())
        const id = e?.id ?? randomUUID()
        if (e) majs.push({ id, data: fiche(o) })
        else nouveaux.push({ id, ...fiche(o) })
        aPlat(id, o.lignes).forEach((ls, i) => (niveaux[i] ??= []).push(...ls))
      }
      return prisma.$transaction([
        prisma.ouvrage.createMany({ data: nouveaux }),
        prisma.ouvrageLigne.deleteMany({ where: { ouvrageId: { in: majs.map((c) => c.id) } } }),
        ...majs.map((c) => prisma.ouvrage.update({ where: { id: c.id }, data: c.data })),
        ...niveaux.map((data) => prisma.ouvrageLigne.createMany({ data })),
      ])
    })
  }

  const aVerifier = ouvrages.filter((o) => o.aVerifier)
  const nb = (n: number) => n.toLocaleString('fr-FR')
  return {
    simulation,
    total: ouvrages.length + erreurs.length + techniques,
    crees: creations.length,
    misAJour: misesAJour.length,
    inchanges: ouvrages.length - creations.length - misesAJour.length,
    ignores: erreurs.length + techniques,
    renommes: [],
    erreurs: erreurs.slice(0, 100),
    notes: [
      techniques && `${nb(techniques)} ligne(s) technique(s) de l’ADCI écartée(s) (« A NE PAS SUPPRIMER », codes vides).`,
      aVerifier.length && `${nb(aVerifier.length)} ouvrage(s) à vérifier avant de les chiffrer : ${aVerifier.slice(0, 15).map((o) => o.code).join(', ')}${aVerifier.length > 15 ? '…' : ''}.`,
      gardes.length && `${nb(gardes.length)} ouvrage(s) créé(s) ou modifié(s) dans GKF, différent(s) dans le fichier : la version GKF est gardée (${gardes.slice(0, 15).map((o) => o.code).join(', ')}${gardes.length > 15 ? '…' : ''}).`,
      'Le prix de vente est recalculé depuis le sous-détail et les coefficients : quelques centimes d’écart avec l’ADCI viennent des arrondis.',
      'Un ouvrage déjà présent (même code) dont la fiche a changé est repris en entier. Aucun ouvrage n’est supprimé.',
    ].filter((n): n is string => !!n),
    apercu: [...creations, ...misesAJour, ...ouvrages].slice(0, 8).map((o) => ({
      ligne: o.ligne,
      code: o.code,
      nom: o.designation,
      famille: o.famille,
      ville: `${o.calcul.prixVente.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} € / ${o.unite ?? '—'}`,
    })),
  }
}
