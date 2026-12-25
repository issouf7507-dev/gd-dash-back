-- AlterTable
ALTER TABLE `photos_rapport` ADD COLUMN `ouvrageId` VARCHAR(40) NULL;

-- AlterTable
ALTER TABLE `rapports_photo` ADD COLUMN `ouvrages` JSON NULL;

