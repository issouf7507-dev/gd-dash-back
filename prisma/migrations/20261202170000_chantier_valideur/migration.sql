-- AlterTable
ALTER TABLE `chantiers` ADD COLUMN `valideurDemandeId` VARCHAR(191) NULL,
    ADD COLUMN `validationDemandeParId` VARCHAR(191) NULL;

-- CreateIndex
CREATE INDEX `chantiers_valideurDemandeId_idx` ON `chantiers`(`valideurDemandeId`);

-- AddForeignKey
ALTER TABLE `chantiers` ADD CONSTRAINT `chantiers_valideurDemandeId_fkey` FOREIGN KEY (`valideurDemandeId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chantiers` ADD CONSTRAINT `chantiers_validationDemandeParId_fkey` FOREIGN KEY (`validationDemandeParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
