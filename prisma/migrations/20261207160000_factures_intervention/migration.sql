-- AlterTable
ALTER TABLE `factures` ADD COLUMN `interventionId` VARCHAR(191) NULL;
-- CreateIndex
CREATE INDEX `factures_interventionId_idx` ON `factures`(`interventionId`);
-- AddForeignKey
ALTER TABLE `factures` ADD CONSTRAINT `factures_interventionId_fkey` FOREIGN KEY (`interventionId`) REFERENCES `interventions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
