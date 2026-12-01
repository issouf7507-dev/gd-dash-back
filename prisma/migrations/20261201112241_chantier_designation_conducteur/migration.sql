-- AlterTable
ALTER TABLE `chantiers` ADD COLUMN `conducteurId` VARCHAR(191) NULL,
    ADD COLUMN `designation` VARCHAR(500) NULL;

-- CreateIndex
CREATE INDEX `chantiers_conducteurId_idx` ON `chantiers`(`conducteurId`);

-- AddForeignKey
ALTER TABLE `chantiers` ADD CONSTRAINT `chantiers_conducteurId_fkey` FOREIGN KEY (`conducteurId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
