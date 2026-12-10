-- Gestion : acomptes de démarrage (échéancier, corrections), imports Pennylane, grille de classement des comptes
-- CreateTable
CREATE TABLE `acomptes_demarrage` (
    `id` VARCHAR(191) NOT NULL,
    `facture` VARCHAR(50) NOT NULL,
    `chantier` VARCHAR(191) NULL,
    `dateFacture` DATE NULL,
    `montantHT` DECIMAL(12, 2) NOT NULL,
    `debut` DATE NULL,
    `dureeMois` INTEGER NULL,
    `statut` ENUM('Repris', 'À valider', 'Intégré au CA', 'Dans le CA de base') NOT NULL,
    `anomalies` JSON NOT NULL,
    `source` JSON NOT NULL,
    `importId` VARCHAR(191) NULL,
    `valideParId` VARCHAR(191) NULL,
    `valideLe` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `acomptes_demarrage_facture_key`(`facture`),
    INDEX `acomptes_demarrage_statut_idx`(`statut`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `echeances_acompte` (
    `id` VARCHAR(191) NOT NULL,
    `acompteId` VARCHAR(191) NOT NULL,
    `mois` DATE NOT NULL,
    `montant` DECIMAL(12, 2) NOT NULL,
    `origine` ENUM('Historique', 'Prévue') NOT NULL,

    INDEX `echeances_acompte_mois_idx`(`mois`),
    UNIQUE INDEX `echeances_acompte_acompteId_mois_key`(`acompteId`, `mois`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `corrections_echeance` (
    `id` VARCHAR(191) NOT NULL,
    `echeanceId` VARCHAR(191) NOT NULL,
    `ancien` DECIMAL(12, 2) NOT NULL,
    `nouveau` DECIMAL(12, 2) NOT NULL,
    `motif` VARCHAR(500) NOT NULL,
    `parNom` VARCHAR(120) NOT NULL,
    `le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `corrections_echeance_echeanceId_idx`(`echeanceId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `imports_gestion` (
    `id` VARCHAR(191) NOT NULL,
    `type` ENUM('Acomptes', 'Pennylane') NOT NULL,
    `fichier` VARCHAR(255) NOT NULL,
    `empreinte` CHAR(64) NOT NULL,
    `periode` DATE NULL,
    `lignes` INTEGER NOT NULL,
    `resume` JSON NOT NULL,
    `remplaceLe` DATETIME(3) NULL,
    `parNom` VARCHAR(120) NOT NULL,
    `le` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `imports_gestion_type_periode_idx`(`type`, `periode`),
    INDEX `imports_gestion_empreinte_idx`(`empreinte`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `charges_pennylane` (
    `id` VARCHAR(191) NOT NULL,
    `importId` VARCHAR(191) NOT NULL,
    `mois` DATE NOT NULL,
    `compte` VARCHAR(20) NOT NULL,
    `libelle` VARCHAR(255) NOT NULL,
    `tiers` VARCHAR(191) NULL,
    `axes` JSON NOT NULL,
    `montant` DECIMAL(12, 2) NOT NULL,
    `poste` ENUM('Main-d’œuvre', 'Matériaux', 'Sous-traitance', 'Autres frais', 'Frais généraux', 'Hors suivi') NOT NULL,
    `ligne` INTEGER NOT NULL,

    INDEX `charges_pennylane_importId_idx`(`importId`),
    INDEX `charges_pennylane_mois_compte_idx`(`mois`, `compte`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `classement_comptes` (
    `compte` VARCHAR(20) NOT NULL,
    `poste` ENUM('Main-d’œuvre', 'Matériaux', 'Sous-traitance', 'Autres frais', 'Frais généraux', 'Hors suivi') NOT NULL,
    `libelle` VARCHAR(255) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`compte`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `acomptes_demarrage` ADD CONSTRAINT `acomptes_demarrage_importId_fkey` FOREIGN KEY (`importId`) REFERENCES `imports_gestion`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `echeances_acompte` ADD CONSTRAINT `echeances_acompte_acompteId_fkey` FOREIGN KEY (`acompteId`) REFERENCES `acomptes_demarrage`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `corrections_echeance` ADD CONSTRAINT `corrections_echeance_echeanceId_fkey` FOREIGN KEY (`echeanceId`) REFERENCES `echeances_acompte`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `charges_pennylane` ADD CONSTRAINT `charges_pennylane_importId_fkey` FOREIGN KEY (`importId`) REFERENCES `imports_gestion`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- Grille de départ (début de compte → poste), modifiable dans Gestion › Import Pennylane.
-- Les autres comptes de charges (classe 6) sont « à classer » ; les autres classes sont hors suivi.
INSERT INTO `classement_comptes` (`compte`, `poste`, `libelle`, `updatedAt`) VALUES
    ('601', 'Matériaux', 'Achats de matières premières', CURRENT_TIMESTAMP(3)),
    ('602', 'Matériaux', 'Achats d’autres approvisionnements', CURRENT_TIMESTAMP(3)),
    ('607', 'Matériaux', 'Achats de marchandises', CURRENT_TIMESTAMP(3)),
    ('604', 'Sous-traitance', 'Achats d’études et prestations de services', CURRENT_TIMESTAMP(3)),
    ('611', 'Sous-traitance', 'Sous-traitance générale', CURRENT_TIMESTAMP(3)),
    ('621', 'Main-d’œuvre', 'Personnel extérieur (intérim)', CURRENT_TIMESTAMP(3)),
    ('641', 'Main-d’œuvre', 'Rémunérations du personnel', CURRENT_TIMESTAMP(3)),
    ('645', 'Main-d’œuvre', 'Charges sociales', CURRENT_TIMESTAMP(3)),
    ('628800', 'Frais généraux', 'Autres charges externes diverses', CURRENT_TIMESTAMP(3));
