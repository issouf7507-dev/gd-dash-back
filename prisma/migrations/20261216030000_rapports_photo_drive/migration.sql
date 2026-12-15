-- AlterTable
ALTER TABLE `photos_rapport` ADD COLUMN `driveFichierId` VARCHAR(200) NULL;

-- CreateTable
CREATE TABLE `dossiers_drive_intervention` (
    `interventionId` VARCHAR(191) NOT NULL,
    `dossierId` VARCHAR(200) NOT NULL,
    `dossierNom` VARCHAR(255) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`interventionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `photos_rapport_rapportId_driveFichierId_idx` ON `photos_rapport`(`rapportId`, `driveFichierId`);

-- AddForeignKey
ALTER TABLE `dossiers_drive_intervention` ADD CONSTRAINT `dossiers_drive_intervention_interventionId_fkey` FOREIGN KEY (`interventionId`) REFERENCES `interventions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

