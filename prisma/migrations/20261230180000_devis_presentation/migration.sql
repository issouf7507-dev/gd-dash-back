-- AlterTable
ALTER TABLE `devis_chiffrages` ADD COLUMN `references` VARCHAR(300) NOT NULL DEFAULT '',
    ADD COLUMN `validiteMois` INTEGER NOT NULL DEFAULT 3;

-- AlterTable
ALTER TABLE `devis_lignes` MODIFY `type` ENUM('titre', 'ligne', 'sousTitre', 'note') NOT NULL DEFAULT 'ligne';
