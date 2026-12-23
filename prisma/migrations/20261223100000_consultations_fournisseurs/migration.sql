-- CreateTable
CREATE TABLE `consultations_fournisseurs` (
    `id` VARCHAR(191) NOT NULL,
    `numero` VARCHAR(20) NULL,
    `provisoire` INTEGER NOT NULL,
    `type` VARCHAR(20) NOT NULL DEFAULT 'Chantier',
    `statut` VARCHAR(20) NOT NULL DEFAULT 'Brouillon',
    `objet` VARCHAR(300) NOT NULL DEFAULT '',
    `chantierId` VARCHAR(191) NULL,
    `acheteurId` VARCHAR(191) NULL,
    `demandeur` VARCHAR(120) NULL,
    `poste` VARCHAR(30) NOT NULL DEFAULT 'Fournitures',
    `dateLivraison` DATE NULL,
    `dateReponse` DATE NULL,
    `adresseLivraison` VARCHAR(500) NULL,
    `remarques` TEXT NULL,
    `lignes` JSON NOT NULL,
    `creeParId` VARCHAR(30) NULL,
    `creeParNom` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `consultations_fournisseurs_numero_key`(`numero`),
    INDEX `consultations_fournisseurs_statut_idx`(`statut`),
    INDEX `consultations_fournisseurs_chantierId_idx`(`chantierId`),
    INDEX `consultations_fournisseurs_acheteurId_idx`(`acheteurId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `participants_consultation` (
    `id` VARCHAR(191) NOT NULL,
    `consultationId` VARCHAR(191) NOT NULL,
    `fournisseurId` VARCHAR(191) NULL,
    `nom` VARCHAR(191) NOT NULL,
    `fraisPort` DECIMAL(12, 2) NULL,
    `envoyeLe` DATETIME(3) NULL,
    `reponduLe` DATETIME(3) NULL,
    `remarque` VARCHAR(500) NULL,
    `ordre` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `participants_consultation_consultationId_idx`(`consultationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `commandes_fournisseurs` (
    `id` VARCHAR(191) NOT NULL,
    `numero` VARCHAR(20) NOT NULL,
    `consultationId` VARCHAR(191) NOT NULL,
    `participantId` VARCHAR(30) NULL,
    `fournisseurId` VARCHAR(191) NULL,
    `fournisseurNom` VARCHAR(191) NOT NULL,
    `chantierId` VARCHAR(191) NULL,
    `poste` VARCHAR(30) NOT NULL,
    `lignes` JSON NOT NULL,
    `montantHT` DECIMAL(12, 2) NOT NULL,
    `fraisPort` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `statut` VARCHAR(20) NOT NULL DEFAULT 'À envoyer',
    `envoyeeLe` DATETIME(3) NULL,
    `envoyeeParNom` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `commandes_fournisseurs_numero_key`(`numero`),
    INDEX `commandes_fournisseurs_consultationId_idx`(`consultationId`),
    INDEX `commandes_fournisseurs_chantierId_idx`(`chantierId`),
    INDEX `commandes_fournisseurs_fournisseurId_idx`(`fournisseurId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `suivi_consultations` (
    `id` VARCHAR(191) NOT NULL,
    `consultationId` VARCHAR(191) NOT NULL,
    `texte` VARCHAR(1000) NOT NULL,
    `auteurNom` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `suivi_consultations_consultationId_idx`(`consultationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `consultations_fournisseurs` ADD CONSTRAINT `consultations_fournisseurs_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `consultations_fournisseurs` ADD CONSTRAINT `consultations_fournisseurs_acheteurId_fkey` FOREIGN KEY (`acheteurId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `participants_consultation` ADD CONSTRAINT `participants_consultation_consultationId_fkey` FOREIGN KEY (`consultationId`) REFERENCES `consultations_fournisseurs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `participants_consultation` ADD CONSTRAINT `participants_consultation_fournisseurId_fkey` FOREIGN KEY (`fournisseurId`) REFERENCES `fournisseurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `commandes_fournisseurs` ADD CONSTRAINT `commandes_fournisseurs_consultationId_fkey` FOREIGN KEY (`consultationId`) REFERENCES `consultations_fournisseurs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `commandes_fournisseurs` ADD CONSTRAINT `commandes_fournisseurs_fournisseurId_fkey` FOREIGN KEY (`fournisseurId`) REFERENCES `fournisseurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `commandes_fournisseurs` ADD CONSTRAINT `commandes_fournisseurs_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `suivi_consultations` ADD CONSTRAINT `suivi_consultations_consultationId_fkey` FOREIGN KEY (`consultationId`) REFERENCES `consultations_fournisseurs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

