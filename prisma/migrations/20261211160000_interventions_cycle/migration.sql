-- AlterTable
ALTER TABLE `interventions` ADD COLUMN `annulationMotif` VARCHAR(500) NULL,
    ADD COLUMN `clotureLe` DATETIME(3) NULL,
    ADD COLUMN `clotureParId` VARCHAR(191) NULL,
    ADD COLUMN `issue` ENUM('Facturée', 'Devis à faire', 'Sans suite', 'Sous contrat') NULL,
    ADD COLUMN `issueMotif` VARCHAR(500) NULL,
    ADD COLUMN `origine` ENUM('Demande', 'Contrat d’entretien', 'Chantier', 'Constat interne') NULL,
    ADD COLUMN `typeIntervention` ENUM('Dépannage', 'Recherche de fuite', 'Mise en sécurité', 'Entretien', 'Constat avant devis', 'SAV') NULL;

-- CreateIndex
CREATE INDEX `interventions_issue_idx` ON `interventions`(`issue`);

-- AddForeignKey
ALTER TABLE `interventions` ADD CONSTRAINT `interventions_clotureParId_fkey` FOREIGN KEY (`clotureParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Reprise : une intervention reliée à une facture, ou « Facturé » dans ADCI, est clôturée « Facturée »
-- (date de clôture : dernière modification). Les autres restent sans issue, à clôturer par le bureau.
UPDATE `interventions` i SET i.`issue` = 'Facturée', i.`clotureLe` = i.`updatedAt`, i.`updatedAt` = i.`updatedAt`
WHERE i.`issue` IS NULL
  AND (i.`statutADCI` = 'Facturé' OR EXISTS (SELECT 1 FROM `factures` f WHERE f.`interventionId` = i.`id`));

-- Origine connue : passage de contrat d'entretien
UPDATE `interventions` SET `origine` = 'Contrat d’entretien', `updatedAt` = `updatedAt`
WHERE `origine` IS NULL AND (`contratId` IS NOT NULL OR `contratCode` IS NOT NULL);
