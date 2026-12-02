-- AlterTable
ALTER TABLE `intervenants` ADD COLUMN `contrat` VARCHAR(40) NULL,
    ADD COLUMN `categorieSalarie` VARCHAR(40) NULL,
    ADD COLUMN `qualification` VARCHAR(100) NULL,
    ADD COLUMN `qualificationComplement` VARCHAR(200) NULL,
    ADD COLUMN `nature` VARCHAR(100) NULL,
    ADD COLUMN `modeTarif` VARCHAR(20) NOT NULL DEFAULT 'Horaire',
    ADD COLUMN `tauxBrut` DECIMAL(10, 2) NULL,
    ADD COLUMN `coefCharge` DECIMAL(6, 3) NULL,
    ADD COLUMN `prixVente` DECIMAL(10, 2) NULL,
    ADD COLUMN `panier` DECIMAL(8, 2) NULL,
    ADD COLUMN `panierComplementaire` DECIMAL(8, 2) NULL,
    ADD COLUMN `transport` DECIMAL(8, 2) NULL;
