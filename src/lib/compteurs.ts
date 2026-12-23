// Numérotation par série : compteur par préfixe et par année (table compteurs).
import { prisma } from './prisma.ts'

/** Prochaine valeur d'une série */
export async function prochain(prefixe: string, annee: number) {
  const c = await prisma.compteur.upsert({
    where: { prefixe_annee: { prefixe, annee } },
    create: { prefixe, annee, valeur: 1 },
    update: { valeur: { increment: 1 } },
  })
  return c.valeur
}

/** Numéro annuel : préfixe, année sur 2 chiffres et rang sur 5 (ex. BC-2600001) */
export async function numeroAnnuel(prefixe: string) {
  const aa = new Date().getFullYear() % 100
  return `${prefixe}-${String(aa).padStart(2, '0')}${String(await prochain(prefixe, aa)).padStart(5, '0')}`
}
