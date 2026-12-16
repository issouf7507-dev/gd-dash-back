// Mail rédigé dans l'application : message saisi, signature de l'expéditeur (HTML ou texte) et citation du mail auquel on répond.
// Version HTML (affichée par les messageries) et version texte (secours, et texte gardé dans l'historique).
import { echapperHtml } from '@gd/shared/signatures'

export interface PartiesMail {
  /** Message saisi, sans signature */
  corps: string
  /** Signature de l'expéditeur, null si elle n'est pas ajoutée */
  signature: { html: string; texte: string } | null
  /** Mail cité sous la réponse (texte) */
  citation?: string | null
}

const POLICE = 'font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1e293b'

const paragraphes = (texte: string) => echapperHtml(texte).replace(/\r?\n/g, '<br>')

export function composerMail({ corps, signature, citation }: PartiesMail): { texte: string; html: string } {
  const message = corps.trimEnd()
  const cite = citation?.trim() || null
  const texte = [message, signature?.texte, cite && `\n${cite}`].filter(Boolean).join('\n\n')
  const html = [
    `<div style="${POLICE}">`,
    `<div>${paragraphes(message)}</div>`,
    signature ? `<br><div>${signature.html}</div>` : '',
    cite ? `<br><br><div style="padding-left:10px;border-left:2px solid #cbd5e1;color:#475569">${paragraphes(cite)}</div>` : '',
    '</div>',
  ].join('')
  return { texte, html }
}
