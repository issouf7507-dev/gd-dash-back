-- Interventions et chantiers : plage horaire (heure de début et de fin, HH:MM), facultative, comme les visites de devis
-- AlterTable
ALTER TABLE `interventions` ADD COLUMN `heureDebut` VARCHAR(5) NULL,
    ADD COLUMN `heureFin` VARCHAR(5) NULL;

-- AlterTable
ALTER TABLE `chantiers` ADD COLUMN `heureDebut` VARCHAR(5) NULL,
    ADD COLUMN `heureFin` VARCHAR(5) NULL;
