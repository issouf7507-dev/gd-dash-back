// Noms de personnes de l'ancien logiciel (ADCI) → utilisateurs GKF. Une correspondance confirmée par l'Admin
// (Paramètres › Reprise des données) fait foi ; sinon le nom est rapproché par trouverPersonne (prénom + nom),
// et enregistré dans la table la première fois pour que l'Admin le confirme ou le corrige.
import { cle, trouverPersonne } from '../modules/chantiers/import.ts'
import { prisma } from './prisma.ts'

/** Noms bidons de l'ancien logiciel : jamais une personne */
const BIDONS = new Set(['anepassupprimer', 'gdcouverture', 'gdcouv'])
export const nomBidon = (nom: string) => BIDONS.has(cle(nom))

export async function resolveurPersonnes() {
  const [personnes, table] = await Promise.all([
    prisma.utilisateur.findMany({ select: { id: true, prenom: true, nom: true } }),
    prisma.correspondanceUtilisateur.findMany({ select: { nomOrigine: true, utilisateurId: true, confirme: true } }),
  ])
  const connus = new Set(table.map((c) => cle(c.nomOrigine)))
  const parCle = new Map(table.filter((c) => c.confirme).map((c) => [cle(c.nomOrigine), c.utilisateurId]))
  /** Noms laissés sans utilisateur */
  const inconnus = new Set<string>()
  const nouveaux = new Map<string, string>()

  const personne = (nom: string | null | undefined): string | null => {
    const n = nom?.replace(/\s+/g, ' ').trim()
    if (!n || nomBidon(n)) return null
    const k = cle(n)
    if (parCle.has(k)) {
      const id = parCle.get(k) ?? null
      if (!id) inconnus.add(n)
      return id
    }
    const id = trouverPersonne(n, personnes)
    if (!id) inconnus.add(n)
    if (!connus.has(k) && !nouveaux.has(k)) nouveaux.set(k, n)
    return id
  }

  /** Enregistre les noms rencontrés pour la première fois (avec l'utilisateur rapproché, s'il y en a un) */
  const enregistrer = async () => {
    if (!nouveaux.size) return
    await prisma.correspondanceUtilisateur.createMany({
      data: [...nouveaux.values()].map((n) => ({ nomOrigine: n.slice(0, 191), utilisateurId: trouverPersonne(n, personnes) })),
      skipDuplicates: true,
    })
  }

  return { personne, inconnus, enregistrer }
}
