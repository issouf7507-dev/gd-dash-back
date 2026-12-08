-- Clients : statut, groupe, champs commerciaux et financiers ; agences et contacts ; mail rattaché à son contact
-- AlterTable
ALTER TABLE `clients` ADD COLUMN `acomptePct` DECIMAL(5, 2) NULL,
    ADD COLUMN `acompteSeuilHT` DECIMAL(12, 2) NULL,
    ADD COLUMN `chargeAffairesId` VARCHAR(191) NULL,
    ADD COLUMN `commandeObligatoire` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `delaiPaiementJours` INTEGER NOT NULL DEFAULT 45,
    ADD COLUMN `domaineEmail` VARCHAR(100) NULL,
    ADD COLUMN `emailFacturation` VARCHAR(191) NULL,
    ADD COLUMN `groupeId` VARCHAR(191) NULL,
    ADD COLUMN `notesInternes` TEXT NULL,
    ADD COLUMN `plafondEncours` DECIMAL(12, 2) NULL,
    ADD COLUMN `remisePct` DECIMAL(5, 2) NULL,
    ADD COLUMN `retenueGarantiePct` DECIMAL(5, 2) NULL,
    ADD COLUMN `siret` VARCHAR(20) NULL,
    ADD COLUMN `statut` ENUM('Prospect', 'Client', 'Inactif') NOT NULL DEFAULT 'Client',
    MODIFY `type` ENUM('Syndic / Gestionnaire', 'Architecte', 'Particulier', 'Entreprise', 'Bailleur / Institution') NOT NULL DEFAULT 'Syndic / Gestionnaire';

-- AlterTable
ALTER TABLE `demandes_mail` ADD COLUMN `contactId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `agences` (
    `id` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(191) NOT NULL,
    `nom` VARCHAR(191) NOT NULL,
    `adresse` VARCHAR(191) NULL,
    `codePostal` VARCHAR(10) NULL,
    `ville` VARCHAR(100) NULL,
    `telephone` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `agences_clientId_nom_key`(`clientId`, `nom`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `contacts` (
    `id` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(191) NOT NULL,
    `agenceId` VARCHAR(191) NULL,
    `nom` VARCHAR(191) NOT NULL,
    `fonction` ENUM('Gestionnaire', 'Comptabilité', 'Assistante', 'Direction', 'Autre') NOT NULL DEFAULT 'Gestionnaire',
    `email` VARCHAR(191) NULL,
    `telDirect` VARCHAR(30) NULL,
    `telPortable` VARCHAR(30) NULL,
    `principal` BOOLEAN NOT NULL DEFAULT false,
    `preferences` TEXT NULL,
    `actif` BOOLEAN NOT NULL DEFAULT true,
    `aQuitteLe` DATE NULL,
    `remplacantId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `contacts_clientId_idx`(`clientId`),
    INDEX `contacts_agenceId_idx`(`agenceId`),
    INDEX `contacts_email_idx`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `clients_groupeId_idx` ON `clients`(`groupeId`);

-- CreateIndex
CREATE INDEX `clients_chargeAffairesId_idx` ON `clients`(`chargeAffairesId`);

-- CreateIndex
CREATE INDEX `clients_domaineEmail_idx` ON `clients`(`domaineEmail`);

-- CreateIndex
CREATE INDEX `demandes_mail_contactId_idx` ON `demandes_mail`(`contactId`);

-- AddForeignKey
ALTER TABLE `clients` ADD CONSTRAINT `clients_groupeId_fkey` FOREIGN KEY (`groupeId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clients` ADD CONSTRAINT `clients_chargeAffairesId_fkey` FOREIGN KEY (`chargeAffairesId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `agences` ADD CONSTRAINT `agences_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `contacts` ADD CONSTRAINT `contacts_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `contacts` ADD CONSTRAINT `contacts_agenceId_fkey` FOREIGN KEY (`agenceId`) REFERENCES `agences`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `contacts` ADD CONSTRAINT `contacts_remplacantId_fkey` FOREIGN KEY (`remplacantId`) REFERENCES `contacts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `demandes_mail` ADD CONSTRAINT `demandes_mail_contactId_fkey` FOREIGN KEY (`contactId`) REFERENCES `contacts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Reprise : un client inactif prend le statut « Inactif »
UPDATE `clients` SET `statut` = 'Inactif' WHERE `actif` = 0;

-- Reprise : familles de l'ancien logiciel → type (bailleurs et institutions)
UPDATE `clients` SET `type` = 'Bailleur / Institution'
WHERE LOWER(COALESCE(`famille`, '')) REGEXP 'bailleur|hlm|habitat|mairie|institution|collectivit|administration';

-- Reprise : domaine e-mail tiré de l'e-mail du client, sauf messageries grand public
UPDATE `clients`
SET `domaineEmail` = LOWER(SUBSTRING_INDEX(`email`, '@', -1))
WHERE `email` LIKE '%@%.%'
  AND LOWER(SUBSTRING_INDEX(`email`, '@', -1)) NOT IN
    ('gmail.com','yahoo.fr','yahoo.com','hotmail.fr','hotmail.com','outlook.fr','outlook.com','live.fr','orange.fr','wanadoo.fr','free.fr','sfr.fr','laposte.net','icloud.com','me.com','neuf.fr','bbox.fr','aol.com','gmx.fr','msn.com');
