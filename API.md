# API GKF : conventions

Toutes les routes sont sous `/api`, et la session est un cookie obtenu par `POST /api/auth/login`.

## Réponses

Une réponse réussie a toujours la même enveloppe, **liste comme détail** :

```json
GET /api/devis        → { "data": [ { "id": "…", "numero": "DGD26-0930", … }, … ] }
GET /api/devis/:id    → { "data": { "id": "…", "numero": "DGD26-0930", … } }
```

- Une liste paginée ajoute `meta` : `{ "data": [...], "meta": { "page": 1, "pageSize": 50, "total": 1631 } }`.
- Pour lire le résultat : `reponse.data` (un tableau pour une liste, un objet pour un détail).

## Erreurs

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "E-mail : Adresse e-mail invalide", "details": { "body": { … }, "champs": { "email": "Adresse e-mail invalide" } } } }
```

- `code` : VALIDATION_ERROR (400), UNAUTHENTICATED (401), FORBIDDEN (403), NOT_FOUND (404), CONFLICT (409).
- `message` : le premier champ en cause, en clair.
- `details.champs` : un message par champ refusé (clé = nom du champ, `adresse.ville` pour un champ imbriqué).
- Une requête refusée ne modifie **rien**.

## Écriture

- **PATCH partiel** : seuls les champs présents dans le corps changent. Un champ absent est conservé, et `null` efface.
- **Dates** : `AAAA-MM-JJ`. Sur un devis, `envoyeLe` et `resultatLe` sont modifiables. Si elles sont absentes, c'est la date du jour quand le statut passe à « Envoyé » ou que le client répond.
- **E-mails** : espaces retirés et minuscules. Une chaîne vide efface l'e-mail (quand il est facultatif).
- **Planification d'un devis** : « Sans objet » est posé par l'API quand le devis est traité (envoyé, transféré, annulé, facturé, terminé, ou réponse du client reçue) sans date de passage. Une intervention ne prend jamais cette valeur.
