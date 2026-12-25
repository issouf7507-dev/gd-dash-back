-- AlterTable
ALTER TABLE `intervenants` ADD COLUMN `derniereConnexionTerrain` DATETIME(3) NULL,
    ADD COLUMN `essaisPinTerrain` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `identifiantTerrain` VARCHAR(40) NULL,
    ADD COLUMN `pinBloqueJusqua` DATETIME(3) NULL,
    ADD COLUMN `pinTerrain` VARCHAR(255) NULL,
    ADD COLUMN `sessionTerrainVersion` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `rapports_intervention` ADD COLUMN `arriveeTerrain` DATETIME(3) NULL,
    ADD COLUMN `auteurTerrainId` VARCHAR(191) NULL,
    ADD COLUMN `clotureTerrainId` VARCHAR(36) NULL,
    ADD COLUMN `clotureTerrainLe` DATETIME(3) NULL,
    ADD COLUMN `departTerrain` DATETIME(3) NULL,
    ADD COLUMN `issueTerrain` VARCHAR(30) NULL,
    ADD COLUMN `sectionsTerrain` JSON NULL,
    ADD COLUMN `signataire` VARCHAR(150) NULL,
    ADD COLUMN `signeLe` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `pointages_terrain` (
    `id` VARCHAR(36) NOT NULL,
    `intervenantId` VARCHAR(191) NOT NULL,
    `interventionId` VARCHAR(191) NOT NULL,
    `type` ENUM('Arrivée', 'Départ') NOT NULL,
    `horodatage` DATETIME(3) NOT NULL,
    `latitude` DOUBLE NULL,
    `longitude` DOUBLE NULL,
    `precision` DOUBLE NULL,
    `recuLe` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `pointages_terrain_interventionId_intervenantId_idx`(`interventionId`, `intervenantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `medias_terrain` (
    `id` VARCHAR(36) NOT NULL,
    `intervenantId` VARCHAR(191) NOT NULL,
    `interventionId` VARCHAR(191) NOT NULL,
    `type` ENUM('Photo', 'Audio', 'Signature') NOT NULL,
    `etape` VARCHAR(20) NULL,
    `commentaire` VARCHAR(1000) NULL,
    `section` VARCHAR(20) NULL,
    `dureeSecondes` INTEGER NULL,
    `prisLe` DATETIME(3) NOT NULL,
    `typeMime` VARCHAR(100) NOT NULL,
    `taille` INTEGER NOT NULL,
    `fichier` VARCHAR(255) NOT NULL,
    `recuLe` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `medias_terrain_interventionId_idx`(`interventionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `intervenants_identifiantTerrain_key` ON `intervenants`(`identifiantTerrain`);

-- CreateIndex
CREATE UNIQUE INDEX `rapports_intervention_clotureTerrainId_key` ON `rapports_intervention`(`clotureTerrainId`);

-- AddForeignKey
ALTER TABLE `rapports_intervention` ADD CONSTRAINT `rapports_intervention_auteurTerrainId_fkey` FOREIGN KEY (`auteurTerrainId`) REFERENCES `intervenants`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `pointages_terrain` ADD CONSTRAINT `pointages_terrain_intervenantId_fkey` FOREIGN KEY (`intervenantId`) REFERENCES `intervenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `pointages_terrain` ADD CONSTRAINT `pointages_terrain_interventionId_fkey` FOREIGN KEY (`interventionId`) REFERENCES `interventions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `medias_terrain` ADD CONSTRAINT `medias_terrain_intervenantId_fkey` FOREIGN KEY (`intervenantId`) REFERENCES `intervenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `medias_terrain` ADD CONSTRAINT `medias_terrain_interventionId_fkey` FOREIGN KEY (`interventionId`) REFERENCES `interventions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

