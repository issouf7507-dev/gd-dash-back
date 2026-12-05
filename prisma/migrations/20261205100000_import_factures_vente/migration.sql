-- Factures de vente importées de l'ancien logiciel : le chantier peut ne pas encore exister.
-- La facture garde alors son client, le code chantier lu et les infos pour créer le chantier.
ALTER TABLE `factures` DROP FOREIGN KEY `factures_chantierId_fkey`;

ALTER TABLE `factures` ADD COLUMN `chantierCode` VARCHAR(50) NULL,
    ADD COLUMN `clientId` VARCHAR(191) NULL,
    ADD COLUMN `infosImport` JSON NULL,
    MODIFY `chantierId` VARCHAR(191) NULL;

CREATE INDEX `factures_clientId_idx` ON `factures`(`clientId`);
CREATE INDEX `factures_chantierCode_idx` ON `factures`(`chantierCode`);

ALTER TABLE `factures` ADD CONSTRAINT `factures_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `factures` ADD CONSTRAINT `factures_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Factures déjà saisies : client repris de leur chantier
UPDATE `factures` f JOIN `chantiers` c ON c.`id` = f.`chantierId` SET f.`clientId` = c.`clientId` WHERE f.`clientId` IS NULL;
