// Dates « jour » (colonnes @db.Date) : échangées avec le front au format ISO `YYYY-MM-DD`.

/** Une date avant 1900 (« 0001-01-01 » : date vide de l'ancien logiciel) est une date absente */
export const isoDate = (d: Date | null) => (d && d.getUTCFullYear() >= 1900 ? d.toISOString().slice(0, 10) : null)

/** `YYYY-MM-DD` → Date à minuit UTC ; undefined reste undefined (champ absent d'un PATCH). */
export const toDate = (d: string | null | undefined) =>
  d === undefined ? undefined : d === null || Number(d.slice(0, 4)) < 1900 ? null : new Date(`${d}T00:00:00Z`)
