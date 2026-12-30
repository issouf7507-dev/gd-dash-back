-- CreateTable
CREATE TABLE `devis_chiffrages` (
    `id` VARCHAR(191) NOT NULL,
    `devisId` VARCHAR(191) NOT NULL,
    `objet` VARCHAR(300) NOT NULL,
    `date` DATE NOT NULL,
    `introduction` TEXT NOT NULL,
    `conditions` TEXT NOT NULL,
    `coefFraisGeneraux` DECIMAL(8, 4) NOT NULL,
    `coefMarge` DECIMAL(8, 4) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `devis_chiffrages_devisId_key`(`devisId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `devis_lignes` (
    `id` VARCHAR(191) NOT NULL,
    `chiffrageId` VARCHAR(191) NOT NULL,
    `ordre` INTEGER NOT NULL,
    `type` ENUM('titre', 'ligne') NOT NULL DEFAULT 'ligne',
    `reference` VARCHAR(50) NULL,
    `descriptif` TEXT NOT NULL,
    `unite` VARCHAR(20) NULL,
    `quantite` DECIMAL(14, 4) NOT NULL DEFAULT 0,
    `heures` DECIMAL(12, 4) NOT NULL DEFAULT 0,
    `debourse` DECIMAL(14, 4) NOT NULL DEFAULT 0,
    `prixForce` DECIMAL(14, 2) NULL,
    `tauxTVA` DECIMAL(5, 2) NOT NULL DEFAULT 10,
    `detail` JSON NULL,

    INDEX `devis_lignes_chiffrageId_ordre_idx`(`chiffrageId`, `ordre`),
    INDEX `devis_lignes_reference_idx`(`reference`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `devis_chiffrages` ADD CONSTRAINT `devis_chiffrages_devisId_fkey` FOREIGN KEY (`devisId`) REFERENCES `devis`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `devis_lignes` ADD CONSTRAINT `devis_lignes_chiffrageId_fkey` FOREIGN KEY (`chiffrageId`) REFERENCES `devis_chiffrages`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
