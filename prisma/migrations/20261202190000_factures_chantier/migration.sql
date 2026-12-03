-- AlterTable
ALTER TABLE `factures` ADD COLUMN `montantHT` DECIMAL(12, 2) NULL,
    ADD COLUMN `fichier` VARCHAR(100) NULL,
    ADD COLUMN `fichierNom` VARCHAR(255) NULL,
    ADD COLUMN `fichierType` VARCHAR(100) NULL;

-- CreateTable
CREATE TABLE `factures_achat` (
    `id` VARCHAR(191) NOT NULL,
    `chantierId` VARCHAR(191) NOT NULL,
    `fournisseurId` VARCHAR(191) NULL,
    `fournisseurNom` VARCHAR(191) NOT NULL,
    `numero` VARCHAR(60) NOT NULL,
    `dateFacture` DATE NOT NULL,
    `dateEcheance` DATE NULL,
    `libelle` VARCHAR(500) NULL,
    `poste` VARCHAR(30) NOT NULL,
    `montantHT` DECIMAL(12, 2) NULL,
    `montantTVA` DECIMAL(12, 2) NULL,
    `montantTTC` DECIMAL(12, 2) NOT NULL,
    `payee` BOOLEAN NOT NULL DEFAULT false,
    `fichier` VARCHAR(100) NULL,
    `fichierNom` VARCHAR(255) NULL,
    `fichierType` VARCHAR(100) NULL,
    `creeParId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `factures_achat_chantierId_idx`(`chantierId`),
    INDEX `factures_achat_fournisseurId_idx`(`fournisseurId`),
    INDEX `factures_achat_dateFacture_idx`(`dateFacture`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `factures_achat` ADD CONSTRAINT `factures_achat_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `factures_achat` ADD CONSTRAINT `factures_achat_fournisseurId_fkey` FOREIGN KEY (`fournisseurId`) REFERENCES `fournisseurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `factures_achat` ADD CONSTRAINT `factures_achat_creeParId_fkey` FOREIGN KEY (`creeParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
