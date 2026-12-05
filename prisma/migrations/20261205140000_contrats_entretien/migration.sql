-- Contrats d'entretien (importés de l'ancien logiciel ou saisis), rattachés à un chantier quand il existe
-- CreateTable
CREATE TABLE `contrats` (
    `id` VARCHAR(191) NOT NULL,
    `numero` VARCHAR(50) NOT NULL,
    `etat` VARCHAR(50) NOT NULL DEFAULT 'Accepté',
    `adresse` VARCHAR(500) NULL,
    `dateDemarrage` DATE NULL,
    `clientId` VARCHAR(191) NULL,
    `chargeAffairesId` VARCHAR(191) NULL,
    `metier` VARCHAR(100) NULL,
    `reference` VARCHAR(500) NULL,
    `chantierId` VARCHAR(191) NULL,
    `chantierCode` VARCHAR(50) NULL,
    `commentaires` TEXT NULL,
    `creeParOrigine` VARCHAR(100) NULL,
    `creeLeOrigine` DATE NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `contrats_numero_key`(`numero`),
    INDEX `contrats_clientId_idx`(`clientId`),
    INDEX `contrats_chantierId_idx`(`chantierId`),
    INDEX `contrats_chantierCode_idx`(`chantierCode`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `contrats` ADD CONSTRAINT `contrats_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `contrats` ADD CONSTRAINT `contrats_chargeAffairesId_fkey` FOREIGN KEY (`chargeAffairesId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `contrats` ADD CONSTRAINT `contrats_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

