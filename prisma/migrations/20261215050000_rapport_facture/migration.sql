-- AlterTable
ALTER TABLE `factures` ADD COLUMN `phase` VARCHAR(100) NULL,
    ADD COLUMN `texteRapport` TEXT NULL;

-- CreateTable
CREATE TABLE `rapports_intervention` (
    `id` VARCHAR(191) NOT NULL,
    `interventionId` VARCHAR(191) NOT NULL,
    `texteOrigine` TEXT NOT NULL,
    `recuLe` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `saisiParId` VARCHAR(191) NULL,
    `texteCorrige` TEXT NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `etat` ENUM('À relire', 'Corrigé', 'Transféré en facture') NOT NULL DEFAULT 'À relire',
    `factureId` VARCHAR(191) NULL,
    `transfereLe` DATETIME(3) NULL,
    `transfereParId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `rapports_intervention_interventionId_key`(`interventionId`),
    UNIQUE INDEX `rapports_intervention_factureId_key`(`factureId`),
    INDEX `rapports_intervention_etat_idx`(`etat`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `corrections_rapport` (
    `id` VARCHAR(191) NOT NULL,
    `rapportId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `texteAvant` TEXT NOT NULL,
    `texteApres` TEXT NOT NULL,
    `motif` VARCHAR(500) NULL,
    `auteurId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `corrections_rapport_rapportId_version_idx`(`rapportId`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `rapports_intervention` ADD CONSTRAINT `rapports_intervention_interventionId_fkey` FOREIGN KEY (`interventionId`) REFERENCES `interventions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rapports_intervention` ADD CONSTRAINT `rapports_intervention_factureId_fkey` FOREIGN KEY (`factureId`) REFERENCES `factures`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `corrections_rapport` ADD CONSTRAINT `corrections_rapport_rapportId_fkey` FOREIGN KEY (`rapportId`) REFERENCES `rapports_intervention`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

