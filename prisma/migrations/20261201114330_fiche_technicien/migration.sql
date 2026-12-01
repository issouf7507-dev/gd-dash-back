-- AlterTable
ALTER TABLE `intervenants` ADD COLUMN `autorisationTravailExpiration` DATE NULL,
    ADD COLUMN `dateEntree` DATE NULL,
    ADD COLUMN `dateNaissance` DATE NULL,
    ADD COLUMN `email` VARCHAR(191) NULL,
    ADD COLUMN `heuresHebdo` DECIMAL(5, 2) NOT NULL DEFAULT 35,
    ADD COLUMN `poste` VARCHAR(60) NULL,
    ADD COLUMN `pseudo` VARCHAR(50) NULL,
    ADD COLUMN `societe` VARCHAR(100) NULL,
    ADD COLUMN `titreSejourExpiration` DATE NULL,
    ADD COLUMN `vehiculeImmatriculation` VARCHAR(20) NULL,
    ADD COLUMN `vehiculeType` VARCHAR(100) NULL,
    ADD COLUMN `visiteMedicaleDerniere` DATE NULL,
    ADD COLUMN `visiteMedicaleProchaine` DATE NULL;

-- CreateTable
CREATE TABLE `habilitations_techniciens` (
    `id` VARCHAR(191) NOT NULL,
    `intervenantId` VARCHAR(191) NOT NULL,
    `libelle` VARCHAR(150) NOT NULL,
    `dateObtention` DATE NULL,
    `dateExpiration` DATE NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `habilitations_techniciens_intervenantId_idx`(`intervenantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `documents_techniciens` (
    `id` VARCHAR(191) NOT NULL,
    `intervenantId` VARCHAR(191) NOT NULL,
    `nom` VARCHAR(255) NOT NULL,
    `type` VARCHAR(100) NOT NULL,
    `taille` INTEGER NOT NULL,
    `fichier` VARCHAR(255) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `documents_techniciens_intervenantId_idx`(`intervenantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `commentaires_techniciens` (
    `id` VARCHAR(191) NOT NULL,
    `intervenantId` VARCHAR(191) NOT NULL,
    `theme` ENUM('Qualité du travail', 'Rendement', 'Comportement professionnel', 'Compétences', 'Axes d’amélioration', 'Autre') NOT NULL,
    `texte` TEXT NOT NULL,
    `auteurId` VARCHAR(191) NULL,
    `auteurNom` VARCHAR(200) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `commentaires_techniciens_intervenantId_createdAt_idx`(`intervenantId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `heures_techniciens` (
    `id` VARCHAR(191) NOT NULL,
    `intervenantId` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `heures` DECIMAL(5, 2) NOT NULL,
    `nature` ENUM('Productive', 'Non productive', 'Absence', 'Récupération') NOT NULL,
    `interventionId` VARCHAR(191) NULL,
    `chantierId` VARCHAR(191) NULL,
    `commentaire` VARCHAR(300) NULL,
    `saisieParId` VARCHAR(191) NULL,
    `validee` BOOLEAN NOT NULL DEFAULT false,
    `valideParId` VARCHAR(191) NULL,
    `valideLe` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `heures_techniciens_intervenantId_date_idx`(`intervenantId`, `date`),
    INDEX `heures_techniciens_validee_idx`(`validee`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `habilitations_techniciens` ADD CONSTRAINT `habilitations_techniciens_intervenantId_fkey` FOREIGN KEY (`intervenantId`) REFERENCES `intervenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `documents_techniciens` ADD CONSTRAINT `documents_techniciens_intervenantId_fkey` FOREIGN KEY (`intervenantId`) REFERENCES `intervenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `commentaires_techniciens` ADD CONSTRAINT `commentaires_techniciens_intervenantId_fkey` FOREIGN KEY (`intervenantId`) REFERENCES `intervenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `commentaires_techniciens` ADD CONSTRAINT `commentaires_techniciens_auteurId_fkey` FOREIGN KEY (`auteurId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `heures_techniciens` ADD CONSTRAINT `heures_techniciens_intervenantId_fkey` FOREIGN KEY (`intervenantId`) REFERENCES `intervenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `heures_techniciens` ADD CONSTRAINT `heures_techniciens_interventionId_fkey` FOREIGN KEY (`interventionId`) REFERENCES `interventions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `heures_techniciens` ADD CONSTRAINT `heures_techniciens_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `heures_techniciens` ADD CONSTRAINT `heures_techniciens_saisieParId_fkey` FOREIGN KEY (`saisieParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `heures_techniciens` ADD CONSTRAINT `heures_techniciens_valideParId_fkey` FOREIGN KEY (`valideParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
