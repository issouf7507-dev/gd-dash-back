-- AlterTable
ALTER TABLE `preparations_chantier` ADD COLUMN `demandeLueLe` DATETIME(3) NULL,
    ADD COLUMN `destinatairesIds` JSON NULL,
    ADD COLUMN `envois` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `motifRefus` TEXT NULL,
    ADD COLUMN `reponseLe` DATETIME(3) NULL,
    ADD COLUMN `transmiseLe` DATETIME(3) NULL,
    ADD COLUMN `transmiseParNom` VARCHAR(120) NULL;

-- CreateTable
CREATE TABLE `bons_fournisseur_preparation` (
    `id` VARCHAR(191) NOT NULL,
    `preparationId` VARCHAR(191) NOT NULL,
    `fournisseurId` VARCHAR(191) NULL,
    `modeRemise` VARCHAR(40) NOT NULL DEFAULT 'Livraison au chantier',
    `lieu` VARCHAR(300) NULL,
    `equipe` VARCHAR(200) NULL,
    `creneau` VARCHAR(100) NULL,
    `bonAdci` VARCHAR(50) NULL,
    `dateSouhaitee` DATE NULL,
    `contactLogistique` VARCHAR(200) NULL,
    `lignes` JSON NOT NULL,
    `verifie` BOOLEAN NOT NULL DEFAULT false,
    `statut` VARCHAR(20) NOT NULL DEFAULT 'Brouillon',
    `transmisLe` DATETIME(3) NULL,
    `transmisParNom` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `bons_fournisseur_preparation_preparationId_idx`(`preparationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `bons_fournisseur_preparation` ADD CONSTRAINT `bons_fournisseur_preparation_preparationId_fkey` FOREIGN KEY (`preparationId`) REFERENCES `preparations_chantier`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `bons_fournisseur_preparation` ADD CONSTRAINT `bons_fournisseur_preparation_fournisseurId_fkey` FOREIGN KEY (`fournisseurId`) REFERENCES `fournisseurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

