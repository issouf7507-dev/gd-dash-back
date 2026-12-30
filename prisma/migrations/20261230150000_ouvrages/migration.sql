-- CreateTable
CREATE TABLE `ouvrages` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(50) NOT NULL,
    `designation` VARCHAR(300) NOT NULL,
    `unite` VARCHAR(20) NULL,
    `famille` VARCHAR(30) NULL,
    `motCle` VARCHAR(200) NULL,
    `descriptif` TEXT NOT NULL,
    `coefMO` DECIMAL(8, 4) NOT NULL DEFAULT 1,
    `coefFRE` DECIMAL(8, 4) NOT NULL DEFAULT 1,
    `coefENG` DECIMAL(8, 4) NOT NULL DEFAULT 1,
    `coefLOC` DECIMAL(8, 4) NOT NULL DEFAULT 1,
    `coefINT` DECIMAL(8, 4) NOT NULL DEFAULT 1,
    `coefST` DECIMAL(8, 4) NOT NULL DEFAULT 1,
    `coefAF` DECIMAL(8, 4) NOT NULL DEFAULT 1,
    `coefFraisGeneraux` DECIMAL(8, 4) NOT NULL DEFAULT 1,
    `coefBenefices` DECIMAL(8, 4) NOT NULL DEFAULT 1,
    `heures` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `debourseSec` DECIMAL(14, 2) NOT NULL DEFAULT 0,
    `prixVente` DECIMAL(14, 2) NOT NULL DEFAULT 0,
    `aVerifier` VARCHAR(300) NULL,
    `empreinte` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ouvrages_code_key`(`code`),
    INDEX `ouvrages_designation_idx`(`designation`),
    INDEX `ouvrages_famille_idx`(`famille`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ouvrage_lignes` (
    `id` VARCHAR(191) NOT NULL,
    `ouvrageId` VARCHAR(191) NOT NULL,
    `parentId` VARCHAR(191) NULL,
    `ordre` INTEGER NOT NULL,
    `nature` ENUM('composant', 'ouvrage', 'texte') NOT NULL DEFAULT 'composant',
    `poste` VARCHAR(5) NULL,
    `reference` VARCHAR(50) NULL,
    `designation` VARCHAR(300) NOT NULL,
    `unite` VARCHAR(20) NULL,
    `quantite` DECIMAL(14, 4) NOT NULL DEFAULT 0,
    `prixAchat` DECIMAL(14, 4) NOT NULL DEFAULT 0,

    INDEX `ouvrage_lignes_ouvrageId_ordre_idx`(`ouvrageId`, `ordre`),
    INDEX `ouvrage_lignes_parentId_idx`(`parentId`),
    INDEX `ouvrage_lignes_reference_idx`(`reference`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ouvrage_lignes` ADD CONSTRAINT `ouvrage_lignes_ouvrageId_fkey` FOREIGN KEY (`ouvrageId`) REFERENCES `ouvrages`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ouvrage_lignes` ADD CONSTRAINT `ouvrage_lignes_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `ouvrage_lignes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
