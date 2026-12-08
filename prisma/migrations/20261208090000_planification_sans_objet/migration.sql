-- « Sans objet » : devis traité (envoyé, transféré, annulé, clos, ou réponse du client reçue) sans passage à prévoir.
-- L'énumération est commune aux devis et aux interventions ; seules les devis prennent cette valeur.
ALTER TABLE `devis` MODIFY `planification` ENUM('À planifier', 'Planifié', 'En attente', 'Annulé', 'Sans objet') NOT NULL DEFAULT 'À planifier';
ALTER TABLE `interventions` MODIFY `planification` ENUM('À planifier', 'Planifié', 'En attente', 'Annulé', 'Sans objet') NOT NULL DEFAULT 'À planifier';

-- Reprise : les devis déjà traités ne sont plus « À planifier »
UPDATE `devis`
SET `planification` = 'Sans objet'
WHERE `planification` = 'À planifier'
  AND `datePassage` IS NULL
  AND (`statutADCI` IN ('Envoyé', 'Transféré', 'Annulé', 'Facturé', 'Terminé') OR `resultat` <> 'En attente');
