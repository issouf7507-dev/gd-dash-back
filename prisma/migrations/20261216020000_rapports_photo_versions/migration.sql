-- AlterTable
ALTER TABLE `rapports_photo` ADD COLUMN `renvoiMotif` VARCHAR(500) NULL,
    ADD COLUMN `soumisLe` DATETIME(3) NULL,
    ADD COLUMN `soumisParId` VARCHAR(191) NULL,
    ADD COLUMN `soumisParNom` VARCHAR(200) NOT NULL DEFAULT '',
    MODIFY `statut` ENUM('Brouillon', 'À valider', 'Validé') NOT NULL DEFAULT 'Brouillon';

-- CreateTable
CREATE TABLE `versions_rapport_photo` (
    `id` VARCHAR(191) NOT NULL,
    `rapportId` VARCHAR(191) NOT NULL,
    `numero` INTEGER NOT NULL,
    `contenu` JSON NOT NULL,
    `auteurId` VARCHAR(191) NULL,
    `auteurNom` VARCHAR(200) NOT NULL,
    `valideParId` VARCHAR(191) NULL,
    `valideParNom` VARCHAR(200) NOT NULL,
    `valideLe` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `suiviNom` VARCHAR(200) NOT NULL DEFAULT '',

    UNIQUE INDEX `versions_rapport_photo_rapportId_numero_key`(`rapportId`, `numero`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `liens_rapport_chantier` (
    `id` VARCHAR(191) NOT NULL,
    `chantierId` VARCHAR(191) NOT NULL,
    `versionId` VARCHAR(191) NOT NULL,
    `creeParId` VARCHAR(191) NULL,
    `creeParNom` VARCHAR(200) NOT NULL DEFAULT '',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `liens_rapport_chantier_versionId_idx`(`versionId`),
    UNIQUE INDEX `liens_rapport_chantier_chantierId_versionId_key`(`chantierId`, `versionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `versions_rapport_photo` ADD CONSTRAINT `versions_rapport_photo_rapportId_fkey` FOREIGN KEY (`rapportId`) REFERENCES `rapports_photo`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `liens_rapport_chantier` ADD CONSTRAINT `liens_rapport_chantier_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `liens_rapport_chantier` ADD CONSTRAINT `liens_rapport_chantier_versionId_fkey` FOREIGN KEY (`versionId`) REFERENCES `versions_rapport_photo`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

