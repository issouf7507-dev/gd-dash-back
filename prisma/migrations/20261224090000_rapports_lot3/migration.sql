-- AlterTable
ALTER TABLE `corrections_rapport` ADD COLUMN `propositionIa` TEXT NULL;

-- AlterTable
ALTER TABLE `rapports_intervention` ADD COLUMN `completeLe` DATETIME(3) NULL,
    ADD COLUMN `relanceLe` DATETIME(3) NULL,
    ADD COLUMN `relanceMessage` VARCHAR(500) NULL,
    ADD COLUMN `relanceParId` VARCHAR(191) NULL;

