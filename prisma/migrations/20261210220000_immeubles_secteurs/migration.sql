-- AlterTable
ALTER TABLE `chantiers` ADD COLUMN `immeubleId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `contrats` ADD COLUMN `immeubleId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `devis` ADD COLUMN `immeubleId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `factures` ADD COLUMN `immeubleId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `interventions` ADD COLUMN `immeubleId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `secteurs` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(30) NOT NULL,
    `libelle` VARCHAR(100) NOT NULL,
    `codesPostaux` JSON NOT NULL,
    `ordre` INTEGER NOT NULL DEFAULT 0,

    UNIQUE INDEX `secteurs_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `immeubles` (
    `id` VARCHAR(191) NOT NULL,
    `cle` VARCHAR(255) NOT NULL,
    `adresse` VARCHAR(500) NOT NULL,
    `codePostal` VARCHAR(10) NULL,
    `ville` VARCHAR(100) NULL,
    `latitude` DOUBLE NULL,
    `longitude` DOUBLE NULL,
    `nom` VARCHAR(191) NULL,
    `clientId` VARCHAR(191) NULL,
    `secteurId` VARCHAR(191) NULL,
    `secteurManuel` BOOLEAN NOT NULL DEFAULT false,
    `codesAcces` TEXT NULL,
    `gardien` VARCHAR(255) NULL,
    `accesToiture` TEXT NULL,
    `typeCouverture` VARCHAR(50) NULL,
    `dtaAmiante` VARCHAR(50) NULL,
    `notesTechniques` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `immeubles_cle_key`(`cle`),
    INDEX `immeubles_clientId_idx`(`clientId`),
    INDEX `immeubles_secteurId_idx`(`secteurId`),
    INDEX `immeubles_codePostal_idx`(`codePostal`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `chantiers_immeubleId_idx` ON `chantiers`(`immeubleId`);

-- CreateIndex
CREATE INDEX `contrats_immeubleId_idx` ON `contrats`(`immeubleId`);

-- CreateIndex
CREATE INDEX `devis_immeubleId_idx` ON `devis`(`immeubleId`);

-- CreateIndex
CREATE INDEX `factures_immeubleId_idx` ON `factures`(`immeubleId`);

-- CreateIndex
CREATE INDEX `interventions_immeubleId_idx` ON `interventions`(`immeubleId`);

-- AddForeignKey
ALTER TABLE `devis` ADD CONSTRAINT `devis_immeubleId_fkey` FOREIGN KEY (`immeubleId`) REFERENCES `immeubles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `interventions` ADD CONSTRAINT `interventions_immeubleId_fkey` FOREIGN KEY (`immeubleId`) REFERENCES `immeubles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chantiers` ADD CONSTRAINT `chantiers_immeubleId_fkey` FOREIGN KEY (`immeubleId`) REFERENCES `immeubles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `factures` ADD CONSTRAINT `factures_immeubleId_fkey` FOREIGN KEY (`immeubleId`) REFERENCES `immeubles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `contrats` ADD CONSTRAINT `contrats_immeubleId_fkey` FOREIGN KEY (`immeubleId`) REFERENCES `immeubles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `immeubles` ADD CONSTRAINT `immeubles_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `immeubles` ADD CONSTRAINT `immeubles_secteurId_fkey` FOREIGN KEY (`secteurId`) REFERENCES `secteurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Secteurs de départ (réglables dans Paramètres › Secteurs)
INSERT INTO `secteurs` (`id`, `code`, `libelle`, `codesPostaux`, `ordre`) VALUES
('sect_paris_centre', 'PARIS-CENTRE', 'Paris Centre', '["75001","75002","75003","75004","75005","75006"]', 1),
('sect_paris_ouest', 'PARIS-OUEST', 'Paris Ouest', '["75007","75008","75015","75016","75116","75017"]', 2),
('sect_paris_nord', 'PARIS-NORD', 'Paris Nord', '["75009","75010","75018","75019"]', 3),
('sect_paris_est', 'PARIS-EST', 'Paris Est', '["75011","75012","75020"]', 4),
('sect_paris_sud', 'PARIS-SUD', 'Paris Sud', '["75013","75014"]', 5),
('sect_92_nord', '92-NORD', '92 Nord', '["92000","92110","92150","92200","92230","92250","92270","92300","92390","92400","92500","92600","92700","92800"]', 6),
('sect_92_sud', '92-SUD', '92 Sud', '["92"]', 7),
('sect_93', '93', 'Seine-Saint-Denis (93)', '["93"]', 8),
('sect_94', '94', 'Val-de-Marne (94)', '["94"]', 9),
('sect_95', '95', 'Val-d’Oise (95)', '["95"]', 10),
('sect_78', '78', 'Yvelines (78)', '["78"]', 11),
('sect_91', '91', 'Essonne (91)', '["91"]', 12),
('sect_77', '77', 'Seine-et-Marne (77)', '["77"]', 13);
