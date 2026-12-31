-- AlterTable
ALTER TABLE `devis_lignes` ADD COLUMN `niveau` INTEGER NULL,
    ADD COLUMN `sautPage` BOOLEAN NOT NULL DEFAULT false;
