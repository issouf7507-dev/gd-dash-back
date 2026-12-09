-- Devis : plage horaire du passage (heure de début et de fin, HH:MM), facultative
-- AlterTable
ALTER TABLE `devis` ADD COLUMN `heureDebut` VARCHAR(5) NULL,
    ADD COLUMN `heureFin` VARCHAR(5) NULL;
