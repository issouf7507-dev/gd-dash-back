// Adresse e-mail : espaces retirés et minuscules AVANT le contrôle du format (« a@b.fr » collé avec un espace est accepté),
// message d'erreur en français.
import { z } from 'zod'

export const MESSAGE_EMAIL = 'Adresse e-mail invalide'

export const email = () => z.string().trim().toLowerCase().pipe(z.email({ message: MESSAGE_EMAIL }))

/** E-mail facultatif : une chaîne vide vaut null */
export const emailOptionnel = () => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), email().nullable())
