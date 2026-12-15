-- AlterTable
ALTER TABLE `factures` ADD COLUMN `visaArchitecteLe` DATE NULL,
    ADD COLUMN `visaArchitecteNom` VARCHAR(150) NULL;

-- CreateTable
CREATE TABLE `lignes_facture` (
    `id` VARCHAR(191) NOT NULL,
    `factureId` VARCHAR(191) NOT NULL,
    `ordre` INTEGER NOT NULL,
    `designation` VARCHAR(500) NOT NULL,
    `quantite` DECIMAL(12, 3) NOT NULL,
    `unite` VARCHAR(20) NULL,
    `prixUnitaireHT` DECIMAL(12, 2) NOT NULL,
    `tauxTVA` DECIMAL(5, 2) NOT NULL,
    `pctCumule` DECIMAL(5, 2) NULL,
    `pctPrecedent` DECIMAL(5, 2) NULL,
    `montantHT` DECIMAL(12, 2) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `lignes_facture_factureId_ordre_idx`(`factureId`, `ordre`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `lignes_facture` ADD CONSTRAINT `lignes_facture_factureId_fkey` FOREIGN KEY (`factureId`) REFERENCES `factures`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

