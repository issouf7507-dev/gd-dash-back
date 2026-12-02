// Emails de la validation d'un chantier : demande au valideur choisi, puis décision à la personne qui l'a demandée.
// Même style que les autres emails de l'appli (tableaux, styles en ligne). Les textes passent par `echapper`.

export interface DonneesValidation {
  prenom: string
  par: string
  numero: string
  designation: string | null
  client: string
  adresse: string
  type: string
  chef: string | null
  equipe: string[]
  heures: number | null
  budget: number | null
  plage: string | null
  lien: string
  /** Demande : null ; décision : Validée ou Refusée, avec le motif d'un refus */
  decision: 'Validée' | 'Refusée' | null
  motif?: string | null
  /** Demande : équipe, heures, budget ou plage modifiés depuis une validation */
  modifie?: boolean
}

const echapper = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const POLICE = "font-family:Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
const euros = (n: number | null) => (n == null ? '—' : n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }))
const heures = (n: number | null) => (n == null ? '—' : `${n.toLocaleString('fr-FR')} h`)

export function objetValidation(d: DonneesValidation) {
  if (d.decision === 'Validée') return `Chantier ${d.numero} validé`
  if (d.decision === 'Refusée') return `Chantier ${d.numero} refusé`
  return `À valider : chantier ${d.numero}${d.designation ? ` – ${d.designation}` : ''}`
}

const phrase = (d: DonneesValidation) =>
  d.decision === 'Validée'
    ? `${d.par} a validé l’équipe, les heures, le budget et la plage du chantier ${d.numero}.`
    : d.decision === 'Refusée'
      ? `${d.par} a refusé le chantier ${d.numero}. Corrigez-le : il repassera à valider.`
      : d.modifie
        ? `${d.par} a modifié l’équipe, les heures, le budget ou la plage du chantier ${d.numero} : il est à valider de nouveau.`
        : `${d.par} vous demande de valider l’équipe, les heures, le budget et la plage du chantier ${d.numero}. Vous pouvez le valider, le refuser ou le modifier vous-même.`

const lignes = (d: DonneesValidation): [string, string][] => [
  ['Chantier', `${d.numero} · ${d.type}`],
  ...(d.designation ? [['Désignation', d.designation] as [string, string]] : []),
  ['Client', d.client],
  ['Adresse', d.adresse],
  ['Chef d’équipe', d.chef ?? '—'],
  ['Équipe', d.equipe.join(', ') || '—'],
  ['Heures prévues', heures(d.heures)],
  ['Budget alloué', euros(d.budget)],
  ['Plage', d.plage ?? '—'],
]

export function texteValidation(d: DonneesValidation) {
  return [
    `Bonjour ${d.prenom},`,
    '',
    phrase(d),
    ...(d.decision === 'Refusée' && d.motif ? ['', `Motif : ${d.motif}`] : []),
    '',
    ...lignes(d).map(([k, v]) => `${k} : ${v}`),
    '',
    `${d.decision ? 'Ouvrir le chantier' : 'Valider, refuser ou modifier'} : ${d.lien}`,
    '',
    'G.D. Couverture',
  ].join('\n')
}

export function htmlValidation(d: DonneesValidation) {
  const titre = d.decision === 'Validée' ? 'Chantier validé' : d.decision === 'Refusée' ? 'Chantier refusé' : 'Un chantier attend votre validation'
  const pastille = d.decision === 'Validée' ? { fond: '#ecfdf5', texte: '#047857' } : d.decision === 'Refusée' ? { fond: '#fef2f2', texte: '#b91c1c' } : { fond: '#fffbeb', texte: '#b45309' }
  const bouton = d.decision ? 'Ouvrir le chantier' : 'Valider, refuser ou modifier'
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${echapper(objetValidation(d))}</title>
</head>
<body style="margin:0;padding:0;background:#f1f3f5;${POLICE}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${echapper(phrase(d))}</div>

<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f1f3f5">
<tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px">

    <tr><td style="background-color:#08172d;background-image:linear-gradient(135deg,#1c51a1 0%,#08172d 55%,#000000 100%);border-radius:20px 20px 0 0;padding:28px 32px 32px">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
        <td style="${POLICE}">
          <div style="color:#ffffff;font-size:16px;font-weight:700">G.D. Couverture</div>
          <div style="color:rgba(255,255,255,0.55);font-size:12px;margin-top:2px">Validation des chantiers</div>
        </td>
        <td align="right" style="${POLICE}">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background:${pastille.fond};color:${pastille.texte};font-size:12px;font-weight:600">${echapper(d.decision ?? 'À valider')}</span>
        </td>
      </tr></table>
      <div style="margin-top:26px;color:#ffffff;font-size:26px;line-height:32px;font-weight:600;letter-spacing:-0.5px;${POLICE}">${titre}</div>
      <div style="margin-top:8px;color:rgba(255,255,255,0.65);font-size:14px;line-height:21px;${POLICE}">Bonjour ${echapper(d.prenom)}, ${echapper(phrase(d))}</div>
    </td></tr>

    <tr><td style="background:#f8fafc;padding:24px 32px 8px">
      ${
        d.decision === 'Refusée' && d.motif
          ? `<div style="margin:0 0 16px;padding:12px 16px;border-radius:12px;background:#fef2f2;color:#991b1b;font-size:14px;line-height:20px;${POLICE}"><strong>Motif :</strong> ${echapper(d.motif)}</div>`
          : ''
      }
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border:1px solid #e2e8f0;border-radius:14px;border-collapse:separate;background:#ffffff">
        ${lignes(d)
          .map(
            ([k, v], i) =>
              `<tr><td style="padding:10px 18px;${i ? 'border-top:1px solid #f1f5f9;' : ''}color:#64748b;font-size:13px;width:38%;${POLICE}">${echapper(k)}</td><td style="padding:10px 18px;${i ? 'border-top:1px solid #f1f5f9;' : ''}color:#0f172a;font-size:14px;font-weight:600;${POLICE}">${echapper(v)}</td></tr>`,
          )
          .join('')}
      </table>

      <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 26px">
        <tr><td style="border-radius:12px;background:#000000">
          <a href="${echapper(d.lien)}" style="display:inline-block;padding:14px 26px;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;border-radius:12px;${POLICE}">${bouton} &nbsp;→</a>
        </td></tr>
      </table>
    </td></tr>

    <tr><td style="background:#ffffff;border-top:1px solid #eef1f4;border-radius:0 0 20px 20px;padding:18px 32px;color:#94a3b8;font-size:12px;line-height:18px;${POLICE}">
      Vous recevez cet email car ${d.decision ? 'vous avez demandé la validation de ce chantier' : 'vous avez été choisi pour valider ce chantier'}.
    </td></tr>

  </table>
</td></tr>
</table>
</body>
</html>`
}
