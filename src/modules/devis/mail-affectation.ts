// Emails sur un devis : au chargé d'affaires ou au conducteur de travaux à qui on le confie, ou aux personnes choisies
// dans le panneau « Suivi ». De quoi il s'agit et un lien pour l'ouvrir.
// Même style que les autres emails de l'appli (tableaux, styles en ligne). Les textes passent par `echapper`.

export interface DonneesDevisConfie {
  /** Vide : « Bonjour, » (destinataire hors application) */
  prenom: string
  par: string
  /** Objet du mail */
  objet: string
  /** Gros titre (« Un devis vous est confié ») */
  titre: string
  /** Phrase d'accroche, après « Bonjour X, » (« Ada vous a désigné chargé d'affaires sur ce devis. ») */
  phrase: string
  /** Message de l'auteur (panneau Suivi) */
  message?: string | null
  numero: string
  client: string | null
  adresse: string
  categorie: string
  descriptif: string
  /** « lundi 14 décembre 2026, 08:00 – 10:00 », ou null si le passage n'est pas planifié */
  passage: string | null
  /** Null : pas de bouton (destinataire sans compte dans l'application) */
  lien: string | null
}

const echapper = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const POLICE = "font-family:Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
const extrait = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 300 ? `${t.slice(0, 300)}…` : t
}
export const objetDevisConfie = (d: DonneesDevisConfie) => d.objet

export function texteDevisConfie(d: DonneesDevisConfie) {
  return [
    d.prenom ? `Bonjour ${d.prenom},` : 'Bonjour,',
    '',
    d.phrase,
    ...(d.message?.trim() ? ['', `Message de ${d.par} :`, d.message.trim()] : []),
    '',
    `Client : ${d.client ?? '—'}`,
    `Adresse : ${d.adresse || '—'}`,
    `Métier : ${d.categorie}`,
    `Passage : ${d.passage ?? 'à planifier'}`,
    ...(d.descriptif.trim() ? ['', extrait(d.descriptif)] : []),
    '',
    ...(d.lien ? [`Ouvrir le devis : ${d.lien}`, ''] : []),
    'G.D. Couverture',
  ].join('\n')
}

const ligne = (libelle: string, valeur: string) =>
  `<tr><td style="padding:4px 0;color:#64748b;font-size:13px;width:90px;vertical-align:top;${POLICE}">${echapper(libelle)}</td><td style="padding:4px 0;color:#0f172a;font-size:13px;font-weight:600;${POLICE}">${echapper(valeur)}</td></tr>`

export function htmlDevisConfie(d: DonneesDevisConfie) {
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${echapper(objetDevisConfie(d))}</title>
</head>
<body style="margin:0;padding:0;background:#f1f3f5;${POLICE}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${echapper(d.phrase)}</div>

<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f1f3f5">
<tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px">

    <tr><td style="background-color:#08172d;background-image:linear-gradient(135deg,#1c51a1 0%,#08172d 55%,#000000 100%);border-radius:20px 20px 0 0;padding:28px 32px 32px">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
        <td style="${POLICE}">
          <div style="color:#ffffff;font-size:16px;font-weight:700">G.D. Couverture</div>
          <div style="color:rgba(255,255,255,0.55);font-size:12px;margin-top:2px">Devis</div>
        </td>
        <td align="right" style="${POLICE}">
          <span style="display:inline-block;padding:6px 12px;border-radius:999px;background:rgba(255,255,255,0.12);color:#ffffff;font-size:12px;font-weight:600">${echapper(d.numero)}</span>
        </td>
      </tr></table>
      <div style="margin-top:26px;color:#ffffff;font-size:26px;line-height:32px;font-weight:600;letter-spacing:-0.5px;${POLICE}">${echapper(d.titre)}</div>
      <div style="margin-top:8px;color:rgba(255,255,255,0.65);font-size:14px;line-height:21px;${POLICE}">Bonjour${d.prenom ? ` ${echapper(d.prenom)}` : ''}, ${echapper(d.phrase)}</div>
    </td></tr>

    <tr><td style="background:#f8fafc;padding:24px 32px 8px">
      ${
        d.message?.trim()
          ? `<div style="margin:0 0 14px;padding:14px 16px;border-left:3px solid #1c51a1;background:#ffffff;border-radius:8px;color:#0f172a;font-size:14px;line-height:21px;white-space:pre-line;${POLICE}"><div style="color:#64748b;font-size:12px;margin-bottom:4px">Message de ${echapper(d.par)}</div>${echapper(d.message.trim())}</div>`
          : ''
      }
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border:1px solid #e2e8f0;border-radius:14px;border-collapse:separate;background:#ffffff">
        <tr><td style="padding:16px 18px">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            ${ligne('Client', d.client ?? '—')}
            ${ligne('Adresse', d.adresse || '—')}
            ${ligne('Métier', d.categorie)}
            ${ligne('Passage', d.passage ?? 'À planifier')}
          </table>
          ${d.descriptif.trim() ? `<div style="margin-top:10px;color:#475569;font-size:13px;line-height:20px;${POLICE}">${echapper(extrait(d.descriptif))}</div>` : ''}
        </td></tr>
      </table>

      ${
        d.lien
          ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:20px 0 26px">
        <tr><td style="border-radius:12px;background:#000000">
          <a href="${echapper(d.lien)}" style="display:inline-block;padding:14px 26px;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;border-radius:12px;${POLICE}">Ouvrir le devis &nbsp;→</a>
        </td></tr>
      </table>`
          : '<div style="height:18px"></div>'
      }
    </td></tr>

    <tr><td style="background:#ffffff;border-top:1px solid #eef1f4;border-radius:0 0 20px 20px;padding:18px 32px;color:#94a3b8;font-size:12px;line-height:18px;${POLICE}">
      Email automatique de G.D. Couverture · Pilotage des activités
    </td></tr>

  </table>
</td></tr>
</table>
</body>
</html>`
}
