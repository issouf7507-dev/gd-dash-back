-- AlterTable
ALTER TABLE `demandes_mail` ADD COLUMN `dossierSavId` VARCHAR(191) NULL,
    MODIFY `statut` ENUM('À traiter', 'Devis créé', 'Intervention créée', 'Chantier créé', 'Facture rattachée', 'Ignorée', 'Erreur', 'Dossier SAV') NOT NULL DEFAULT 'À traiter',
    MODIFY `boite` ENUM('Devis', 'Intervention', 'Chantier', 'Facture', 'Règlement', 'Relance devis', 'CR chantier', 'SAV') NULL;

-- AlterTable
ALTER TABLE `interventions` ADD COLUMN `dossierSavId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `dossiers_sav` (
    `id` VARCHAR(191) NOT NULL,
    `numero` VARCHAR(50) NOT NULL,
    `objet` VARCHAR(500) NOT NULL,
    `description` TEXT NOT NULL,
    `statut` ENUM('Ouvert', 'Planifié', 'Résolu', 'Clos') NOT NULL DEFAULT 'Ouvert',
    `priseEnCharge` ENUM('À définir', 'Sous garantie', 'Facturable') NOT NULL DEFAULT 'À définir',
    `clientId` VARCHAR(191) NULL,
    `chantierId` VARCHAR(191) NULL,
    `adresse` VARCHAR(500) NOT NULL DEFAULT '',
    `codePostal` VARCHAR(10) NULL,
    `ville` VARCHAR(100) NULL,
    `categorie` ENUM('Couverture', 'Plomberie', 'Étanchéité', 'Ravalement / Peinture') NULL,
    `responsableId` VARCHAR(191) NULL,
    `devisId` VARCHAR(191) NULL,
    `factureId` VARCHAR(191) NULL,
    `commentaires` TEXT NOT NULL,
    `creeParId` VARCHAR(191) NULL,
    `ouvertLe` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `closLe` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `dossiers_sav_numero_key`(`numero`),
    INDEX `dossiers_sav_statut_idx`(`statut`),
    INDEX `dossiers_sav_clientId_idx`(`clientId`),
    INDEX `dossiers_sav_chantierId_idx`(`chantierId`),
    INDEX `dossiers_sav_responsableId_idx`(`responsableId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `interventions` ADD CONSTRAINT `interventions_dossierSavId_fkey` FOREIGN KEY (`dossierSavId`) REFERENCES `dossiers_sav`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `demandes_mail` ADD CONSTRAINT `demandes_mail_dossierSavId_fkey` FOREIGN KEY (`dossierSavId`) REFERENCES `dossiers_sav`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `dossiers_sav` ADD CONSTRAINT `dossiers_sav_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `dossiers_sav` ADD CONSTRAINT `dossiers_sav_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `dossiers_sav` ADD CONSTRAINT `dossiers_sav_responsableId_fkey` FOREIGN KEY (`responsableId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `dossiers_sav` ADD CONSTRAINT `dossiers_sav_devisId_fkey` FOREIGN KEY (`devisId`) REFERENCES `devis`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `dossiers_sav` ADD CONSTRAINT `dossiers_sav_factureId_fkey` FOREIGN KEY (`factureId`) REFERENCES `factures`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `dossiers_sav` ADD CONSTRAINT `dossiers_sav_creeParId_fkey` FOREIGN KEY (`creeParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

