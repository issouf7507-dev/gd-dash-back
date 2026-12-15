-- AlterTable
ALTER TABLE `heures_techniciens` ADD COLUMN `coutHoraireValide` DECIMAL(8, 2) NULL;

-- CreateTable
CREATE TABLE `validations_pointage` (
    `id` VARCHAR(191) NOT NULL,
    `semaine` DATE NOT NULL,
    `action` ENUM('Validation', 'Dévalidation') NOT NULL,
    `chantierId` VARCHAR(191) NULL,
    `motif` VARCHAR(500) NULL,
    `nbLignes` INTEGER NOT NULL,
    `heures` DECIMAL(8, 2) NOT NULL,
    `auteurId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `validations_pointage_semaine_idx`(`semaine`),
    INDEX `validations_pointage_chantierId_idx`(`chantierId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `heures_techniciens_chantierId_validee_idx` ON `heures_techniciens`(`chantierId`, `validee`);

-- CreateIndex
CREATE INDEX `heures_techniciens_date_idx` ON `heures_techniciens`(`date`);

-- AddForeignKey
ALTER TABLE `validations_pointage` ADD CONSTRAINT `validations_pointage_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `validations_pointage` ADD CONSTRAINT `validations_pointage_auteurId_fkey` FOREIGN KEY (`auteurId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

