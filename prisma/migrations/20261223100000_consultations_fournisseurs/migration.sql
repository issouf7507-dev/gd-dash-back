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
    `numero` VARCHAR(20) NULL,
    `provisoire` INTEGER NOT NULL DEFAULT 0,
    `type` VARCHAR(20) NOT NULL DEFAULT 'Chantier',
    `statut` VARCHAR(20) NOT NULL DEFAULT 'Brouillon',
    `objet` VARCHAR(300) NOT NULL DEFAULT '',
    `consultationId` VARCHAR(191) NULL,
    `participantId` VARCHAR(30) NULL,
    `fournisseurId` VARCHAR(191) NULL,
    `fournisseurNom` VARCHAR(191) NOT NULL DEFAULT '',
    `contact` VARCHAR(191) NULL,
    `chantierId` VARCHAR(191) NULL,
    `poste` VARCHAR(30) NOT NULL DEFAULT 'Fournitures',
    `demandeur` VARCHAR(120) NULL,
    `dateCommande` DATE NULL,
    `dateLivraison` DATE NULL,
    `adresseLivraison` VARCHAR(500) NULL,
    `ouverte` BOOLEAN NOT NULL DEFAULT false,
    `paiementDirect` BOOLEAN NOT NULL DEFAULT false,
    `mentions` TEXT NULL,
    `lignes` JSON NOT NULL,
    `montantHT` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `fraisPort` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `envoyeeLe` DATETIME(3) NULL,
    `envoyeeParNom` VARCHAR(120) NULL,
    `aRenvoyer` BOOLEAN NOT NULL DEFAULT false,
    `confirmeeLe` DATETIME(3) NULL,
    `relances` INTEGER NOT NULL DEFAULT 0,
    `relanceeLe` DATETIME(3) NULL,
    `creeParId` VARCHAR(30) NULL,
    `creeParNom` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `commandes_fournisseurs_numero_key`(`numero`),
    INDEX `commandes_fournisseurs_consultationId_idx`(`consultationId`),
    INDEX `commandes_fournisseurs_chantierId_idx`(`chantierId`),
    INDEX `commandes_fournisseurs_fournisseurId_idx`(`fournisseurId`),
    INDEX `commandes_fournisseurs_statut_idx`(`statut`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `livraisons_commandes` (
    `id` VARCHAR(191) NOT NULL,
    `commandeId` VARCHAR(191) NOT NULL,
    `numeroBL` VARCHAR(60) NOT NULL,
    `date` DATE NOT NULL,
    `lignes` JSON NOT NULL,
    `remarque` VARCHAR(500) NULL,
    `creeParNom` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `livraisons_commandes_commandeId_idx`(`commandeId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `suivi_commandes` (
    `id` VARCHAR(191) NOT NULL,
    `commandeId` VARCHAR(191) NOT NULL,
    `texte` VARCHAR(1000) NOT NULL,
    `auteurNom` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `suivi_commandes_commandeId_idx`(`commandeId`),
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
ALTER TABLE `commandes_fournisseurs` ADD CONSTRAINT `commandes_fournisseurs_consultationId_fkey` FOREIGN KEY (`consultationId`) REFERENCES `consultations_fournisseurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `commandes_fournisseurs` ADD CONSTRAINT `commandes_fournisseurs_fournisseurId_fkey` FOREIGN KEY (`fournisseurId`) REFERENCES `fournisseurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `commandes_fournisseurs` ADD CONSTRAINT `commandes_fournisseurs_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `livraisons_commandes` ADD CONSTRAINT `livraisons_commandes_commandeId_fkey` FOREIGN KEY (`commandeId`) REFERENCES `commandes_fournisseurs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `suivi_commandes` ADD CONSTRAINT `suivi_commandes_commandeId_fkey` FOREIGN KEY (`commandeId`) REFERENCES `commandes_fournisseurs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `suivi_consultations` ADD CONSTRAINT `suivi_consultations_consultationId_fkey` FOREIGN KEY (`consultationId`) REFERENCES `consultations_fournisseurs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

