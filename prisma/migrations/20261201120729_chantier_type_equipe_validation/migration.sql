-- AlterTable
ALTER TABLE `chantiers` ADD COLUMN `budgetAlloue` DECIMAL(12, 2) NULL,
    ADD COLUMN `heuresPrevues` DECIMAL(8, 2) NULL,
    ADD COLUMN `technicienId` VARCHAR(191) NULL,
    ADD COLUMN `type` ENUM('Gros chantier', 'Petit chantier') NOT NULL DEFAULT 'Gros chantier',
    ADD COLUMN `validation` ENUM('À valider', 'Validée', 'Refusée') NOT NULL DEFAULT 'À valider',
    ADD COLUMN `validationMotif` VARCHAR(500) NULL,
    ADD COLUMN `valideLe` DATETIME(3) NULL,
    ADD COLUMN `valideParId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `_EquipeChantier` (
    `A` VARCHAR(191) NOT NULL,
    `B` VARCHAR(191) NOT NULL,

    UNIQUE INDEX `_EquipeChantier_AB_unique`(`A`, `B`),
    INDEX `_EquipeChantier_B_index`(`B`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `chantiers_technicienId_idx` ON `chantiers`(`technicienId`);

-- CreateIndex
CREATE INDEX `chantiers_type_idx` ON `chantiers`(`type`);

-- CreateIndex
CREATE INDEX `chantiers_validation_idx` ON `chantiers`(`validation`);

-- AddForeignKey
ALTER TABLE `chantiers` ADD CONSTRAINT `chantiers_technicienId_fkey` FOREIGN KEY (`technicienId`) REFERENCES `intervenants`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `chantiers` ADD CONSTRAINT `chantiers_valideParId_fkey` FOREIGN KEY (`valideParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `_EquipeChantier` ADD CONSTRAINT `_EquipeChantier_A_fkey` FOREIGN KEY (`A`) REFERENCES `chantiers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `_EquipeChantier` ADD CONSTRAINT `_EquipeChantier_B_fkey` FOREIGN KEY (`B`) REFERENCES `intervenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Chantiers déjà saisis : considérés comme validés (la validation ne s'applique qu'aux nouveaux)
UPDATE `chantiers` SET `validation` = 'Validée', `valideLe` = NOW(3);

-- Ancien logiciel : les numéros CHTP… sont des petits chantiers
UPDATE `chantiers` SET `type` = 'Petit chantier' WHERE `numero` LIKE 'CHTP%';
