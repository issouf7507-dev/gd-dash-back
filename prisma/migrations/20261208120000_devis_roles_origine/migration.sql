-- Devis : chargé d'affaires, origine de la demande, intervention d'origine (et son chef d'équipe)
-- AlterTable
ALTER TABLE `devis` ADD COLUMN `chargeAffairesId` VARCHAR(191) NULL,
    ADD COLUMN `interventionOrigineId` VARCHAR(191) NULL,
    ADD COLUMN `origine` ENUM('Mail client', 'Téléphone', 'Visite commerciale', 'Suite à intervention') NULL;

-- CreateIndex
CREATE INDEX `devis_chargeAffairesId_idx` ON `devis`(`chargeAffairesId`);

-- CreateIndex
CREATE INDEX `devis_interventionOrigineId_idx` ON `devis`(`interventionOrigineId`);

-- AddForeignKey
ALTER TABLE `devis` ADD CONSTRAINT `devis_chargeAffairesId_fkey` FOREIGN KEY (`chargeAffairesId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `devis` ADD CONSTRAINT `devis_interventionOrigineId_fkey` FOREIGN KEY (`interventionOrigineId`) REFERENCES `interventions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Reprise : un devis créé depuis un mail reçu (ou rattaché à ce mail) vient d'un mail client
UPDATE `devis` d
SET d.`origine` = 'Mail client'
WHERE d.`origine` IS NULL
  AND EXISTS (SELECT 1 FROM `demandes_mail` m WHERE m.`devisId` = d.`id` AND m.`statut` = 'Devis créé');
