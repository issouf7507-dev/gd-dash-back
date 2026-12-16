-- CreateTable
CREATE TABLE `rapports_photo` (
    `id` VARCHAR(191) NOT NULL,
    `interventionId` VARCHAR(191) NOT NULL,
    `devisId` VARCHAR(191) NULL,
    `chantierId` VARCHAR(191) NULL,
    `statut` ENUM('Brouillon') NOT NULL DEFAULT 'Brouillon',
    `version` INTEGER NOT NULL DEFAULT 1,
    `modele` ENUM('Avant / Après', 'Synthèse de visite', 'Détail technique') NOT NULL DEFAULT 'Synthèse de visite',
    `rangeesParPage` INTEGER NOT NULL DEFAULT 2,
    `objet` VARCHAR(500) NOT NULL,
    `clientNom` VARCHAR(191) NOT NULL,
    `site` VARCHAR(500) NOT NULL,
    `ordreService` VARCHAR(100) NULL,
    `datePassage` DATE NULL,
    `contexte` TEXT NOT NULL,
    `conclusion` TEXT NOT NULL,
    `suiviParId` VARCHAR(191) NULL,
    `suiviNom` VARCHAR(200) NOT NULL DEFAULT '',
    `suiviFonction` VARCHAR(100) NOT NULL DEFAULT '',
    `suiviTelephone` VARCHAR(30) NOT NULL DEFAULT '',
    `suiviEmail` VARCHAR(191) NOT NULL DEFAULT '',
    `creeParId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `rapports_photo_interventionId_idx`(`interventionId`),
    INDEX `rapports_photo_devisId_idx`(`devisId`),
    INDEX `rapports_photo_chantierId_idx`(`chantierId`),
    INDEX `rapports_photo_statut_idx`(`statut`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `photos_rapport` (
    `id` VARCHAR(191) NOT NULL,
    `rapportId` VARCHAR(191) NOT NULL,
    `ordre` INTEGER NOT NULL,
    `etape` VARCHAR(40) NOT NULL DEFAULT '',
    `commentaire` TEXT NOT NULL,
    `nom` VARCHAR(255) NOT NULL,
    `fichier` VARCHAR(255) NOT NULL,
    `type` VARCHAR(50) NOT NULL,
    `taille` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `photos_rapport_rapportId_ordre_idx`(`rapportId`, `ordre`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `rapports_photo` ADD CONSTRAINT `rapports_photo_interventionId_fkey` FOREIGN KEY (`interventionId`) REFERENCES `interventions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rapports_photo` ADD CONSTRAINT `rapports_photo_devisId_fkey` FOREIGN KEY (`devisId`) REFERENCES `devis`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rapports_photo` ADD CONSTRAINT `rapports_photo_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rapports_photo` ADD CONSTRAINT `rapports_photo_suiviParId_fkey` FOREIGN KEY (`suiviParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rapports_photo` ADD CONSTRAINT `rapports_photo_creeParId_fkey` FOREIGN KEY (`creeParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `photos_rapport` ADD CONSTRAINT `photos_rapport_rapportId_fkey` FOREIGN KEY (`rapportId`) REFERENCES `rapports_photo`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

