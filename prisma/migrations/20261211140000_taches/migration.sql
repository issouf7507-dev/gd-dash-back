-- CreateTable
CREATE TABLE `taches` (
    `id` VARCHAR(191) NOT NULL,
    `reference` VARCHAR(20) NOT NULL,
    `intitule` VARCHAR(200) NOT NULL,
    `description` TEXT NOT NULL,
    `statut` ENUM('À qualifier', 'À affecter', 'Affectée', 'Prise en charge', 'En cours', 'En attente d’informations', 'En attente d’un tiers', 'Bloquée', 'À contrôler', 'À corriger', 'Validée', 'Terminée', 'Annulée') NOT NULL DEFAULT 'À affecter',
    `priorite` ENUM('Critique', 'Urgente', 'Importante', 'Normale', 'Faible') NOT NULL DEFAULT 'Normale',
    `module` VARCHAR(20) NOT NULL DEFAULT 'autre',
    `dossierId` VARCHAR(50) NULL,
    `dossierNumero` VARCHAR(50) NULL,
    `demandeurId` VARCHAR(191) NULL,
    `responsableId` VARCHAR(191) NULL,
    `suppleantId` VARCHAR(191) NULL,
    `associes` JSON NULL,
    `debutPrevu` DATE NULL,
    `echeance` DATE NULL,
    `dureeEstimeeMin` INTEGER NULL,
    `blocageMotif` VARCHAR(60) NULL,
    `regle` VARCHAR(60) NULL,
    `affecteeLe` DATETIME(3) NULL,
    `termineeLe` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `taches_reference_key`(`reference`),
    INDEX `taches_responsableId_statut_idx`(`responsableId`, `statut`),
    INDEX `taches_regle_dossierId_idx`(`regle`, `dossierId`),
    INDEX `taches_statut_idx`(`statut`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `evenements_taches` (
    `id` VARCHAR(191) NOT NULL,
    `tacheId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NULL,
    `type` VARCHAR(20) NOT NULL,
    `avant` VARCHAR(200) NULL,
    `apres` VARCHAR(200) NULL,
    `texte` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `evenements_taches_tacheId_createdAt_idx`(`tacheId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `taches` ADD CONSTRAINT `taches_demandeurId_fkey` FOREIGN KEY (`demandeurId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `taches` ADD CONSTRAINT `taches_responsableId_fkey` FOREIGN KEY (`responsableId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `taches` ADD CONSTRAINT `taches_suppleantId_fkey` FOREIGN KEY (`suppleantId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `evenements_taches` ADD CONSTRAINT `evenements_taches_tacheId_fkey` FOREIGN KEY (`tacheId`) REFERENCES `taches`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `evenements_taches` ADD CONSTRAINT `evenements_taches_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

