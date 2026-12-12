-- CreateTable
CREATE TABLE `absences_techniciens` (
    `id` VARCHAR(191) NOT NULL,
    `intervenantId` VARCHAR(191) NOT NULL,
    `motif` ENUM('Congés payés', 'Maladie', 'Formation', 'École (alternance)', 'Fin de mission (intérim)', 'Autre') NOT NULL,
    `debut` DATE NOT NULL,
    `fin` DATE NOT NULL,
    `periode` ENUM('Journée', 'Matin', 'Après-midi') NOT NULL DEFAULT 'Journée',
    `commentaire` VARCHAR(500) NULL,
    `creeParId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `absences_techniciens_intervenantId_debut_idx`(`intervenantId`, `debut`),
    INDEX `absences_techniciens_debut_fin_idx`(`debut`, `fin`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `absences_techniciens` ADD CONSTRAINT `absences_techniciens_intervenantId_fkey` FOREIGN KEY (`intervenantId`) REFERENCES `intervenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `absences_techniciens` ADD CONSTRAINT `absences_techniciens_creeParId_fkey` FOREIGN KEY (`creeParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

