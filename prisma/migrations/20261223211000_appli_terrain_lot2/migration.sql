-- AlterTable
ALTER TABLE `medias_terrain` ADD COLUMN `annotations` JSON NULL;

-- AlterTable
ALTER TABLE `rapports_intervention` ADD COLUMN `demandeDevisTerrain` JSON NULL,
    ADD COLUMN `devisTerrainId` VARCHAR(191) NULL,
    ADD COLUMN `materielTerrain` JSON NULL,
    ADD COLUMN `trajetMinutes` INTEGER NULL;

-- CreateTable
CREATE TABLE `journees_chantier_terrain` (
    `id` VARCHAR(36) NOT NULL,
    `chantierId` VARCHAR(191) NOT NULL,
    `chefId` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `lignes` JSON NOT NULL,
    `pauseMinutes` INTEGER NOT NULL DEFAULT 0,
    `travail` VARCHAR(300) NOT NULL,
    `observation` TEXT NULL,
    `latitude` DOUBLE NULL,
    `longitude` DOUBLE NULL,
    `distance` INTEGER NULL,
    `recuLe` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `journees_chantier_terrain_chantierId_date_key`(`chantierId`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `journees_chantier_terrain` ADD CONSTRAINT `journees_chantier_terrain_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `journees_chantier_terrain` ADD CONSTRAINT `journees_chantier_terrain_chefId_fkey` FOREIGN KEY (`chefId`) REFERENCES `intervenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

