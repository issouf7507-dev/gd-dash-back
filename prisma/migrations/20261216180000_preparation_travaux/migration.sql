-- CreateTable
CREATE TABLE `preparations_chantier` (
    `id` VARCHAR(191) NOT NULL,
    `chantierId` VARCHAR(191) NOT NULL,
    `statut` VARCHAR(20) NOT NULL DEFAULT 'Brouillon',
    `typeActivite` VARCHAR(40) NULL,
    `referentId` VARCHAR(191) NULL,
    `reponseAttendueLe` DATE NULL,
    `organisation` VARCHAR(20) NOT NULL DEFAULT 'Équipe interne',
    `propositionBureau` TEXT NULL,
    `contactSite` VARCHAR(200) NULL,
    `telephoneSite` VARCHAR(30) NULL,
    `accesTexte` TEXT NULL,
    `parcoursAcces` JSON NULL,
    `accesConfirme` BOOLEAN NOT NULL DEFAULT false,
    `avisReferent` TEXT NULL,
    `chefEquipeId` VARCHAR(191) NULL,
    `membresIds` JSON NULL,
    `dureeJours` DECIMAL(6, 2) NULL,
    `heuresParJour` DECIMAL(5, 2) NULL,
    `sousTraitantId` VARCHAR(191) NULL,
    `forfaitHT` DECIMAL(12, 2) NULL,
    `bonAdci` VARCHAR(50) NULL,
    `bonAdciVerifie` BOOLEAN NOT NULL DEFAULT false,
    `repartitionFournitures` TEXT NULL,
    `besoinCordiste` BOOLEAN NOT NULL DEFAULT false,
    `cordisteConfirme` BOOLEAN NOT NULL DEFAULT false,
    `dateDebut` DATE NULL,
    `dateFin` DATE NULL,
    `heureRdv` VARCHAR(5) NULL,
    `descriptif` TEXT NULL,
    `specificites` TEXT NULL,
    `remarquesInternes` TEXT NULL,
    `materiel` JSON NULL,
    `autreMateriel` VARCHAR(300) NULL,
    `moyensConfirmes` BOOLEAN NOT NULL DEFAULT false,
    `materiaux` TEXT NULL,
    `debourse` JSON NULL,
    `superviseurId` VARCHAR(191) NULL,
    `valideLe` DATETIME(3) NULL,
    `motifRetour` TEXT NULL,
    `creeParId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `preparations_chantier_chantierId_key`(`chantierId`),
    INDEX `preparations_chantier_statut_idx`(`statut`),
    INDEX `preparations_chantier_referentId_idx`(`referentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `suivis_preparation` (
    `id` VARCHAR(191) NOT NULL,
    `preparationId` VARCHAR(191) NOT NULL,
    `auteurId` VARCHAR(191) NULL,
    `auteurNom` VARCHAR(200) NOT NULL,
    `etape` VARCHAR(20) NOT NULL,
    `texte` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `suivis_preparation_preparationId_idx`(`preparationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `preparations_chantier` ADD CONSTRAINT `preparations_chantier_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `preparations_chantier` ADD CONSTRAINT `preparations_chantier_referentId_fkey` FOREIGN KEY (`referentId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `preparations_chantier` ADD CONSTRAINT `preparations_chantier_chefEquipeId_fkey` FOREIGN KEY (`chefEquipeId`) REFERENCES `intervenants`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `preparations_chantier` ADD CONSTRAINT `preparations_chantier_sousTraitantId_fkey` FOREIGN KEY (`sousTraitantId`) REFERENCES `intervenants`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `preparations_chantier` ADD CONSTRAINT `preparations_chantier_superviseurId_fkey` FOREIGN KEY (`superviseurId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `preparations_chantier` ADD CONSTRAINT `preparations_chantier_creeParId_fkey` FOREIGN KEY (`creeParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `suivis_preparation` ADD CONSTRAINT `suivis_preparation_preparationId_fkey` FOREIGN KEY (`preparationId`) REFERENCES `preparations_chantier`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

