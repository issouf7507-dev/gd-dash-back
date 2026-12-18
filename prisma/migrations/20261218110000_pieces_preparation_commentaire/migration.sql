-- AlterTable
ALTER TABLE `pieces_preparation` ADD COLUMN `commentaire` TEXT NULL,
    ADD COLUMN `diffuserEquipe` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `diffuserSousTraitant` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `ordre` INTEGER NOT NULL DEFAULT 0;

