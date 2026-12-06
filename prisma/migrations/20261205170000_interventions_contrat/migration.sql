-- Intervention rattachée à son contrat d'entretien (ou code contrat lu à l'import, en attendant le contrat)
-- AlterTable
ALTER TABLE `interventions` ADD COLUMN `contratCode` VARCHAR(50) NULL,
    ADD COLUMN `contratId` VARCHAR(191) NULL;


-- CreateIndex
CREATE INDEX `interventions_contratId_idx` ON `interventions`(`contratId`);

-- CreateIndex
CREATE INDEX `interventions_contratCode_idx` ON `interventions`(`contratCode`);

-- AddForeignKey
ALTER TABLE `interventions` ADD CONSTRAINT `interventions_contratId_fkey` FOREIGN KEY (`contratId`) REFERENCES `contrats`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

