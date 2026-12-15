-- CreateTable
CREATE TABLE `retenues_garantie` (
    `id` VARCHAR(191) NOT NULL,
    `chantierId` VARCHAR(191) NULL,
    `factureId` VARCHAR(191) NULL,
    `clientId` VARCHAR(191) NULL,
    `montant` DECIMAL(12, 2) NOT NULL,
    `tauxPct` DECIMAL(5, 2) NULL,
    `dateReception` DATE NULL,
    `dateLiberation` DATE NULL,
    `dateLiberationManuelle` BOOLEAN NOT NULL DEFAULT false,
    `reserves` TEXT NULL,
    `cautionBancaire` BOOLEAN NOT NULL DEFAULT false,
    `cautionReference` VARCHAR(100) NULL,
    `statut` ENUM('RETENUE', 'A_RECLAMER', 'RECLAMEE', 'LIBEREE') NOT NULL DEFAULT 'RETENUE',
    `reclameeLe` DATE NULL,
    `relanceLe` DATE NULL,
    `libereeLe` DATE NULL,
    `notes` TEXT NULL,
    `creeParId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `retenues_garantie_chantierId_idx`(`chantierId`),
    INDEX `retenues_garantie_factureId_idx`(`factureId`),
    INDEX `retenues_garantie_clientId_idx`(`clientId`),
    INDEX `retenues_garantie_statut_idx`(`statut`),
    INDEX `retenues_garantie_dateLiberation_idx`(`dateLiberation`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `retenues_garantie` ADD CONSTRAINT `retenues_garantie_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `retenues_garantie` ADD CONSTRAINT `retenues_garantie_factureId_fkey` FOREIGN KEY (`factureId`) REFERENCES `factures`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `retenues_garantie` ADD CONSTRAINT `retenues_garantie_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

