-- CreateTable
CREATE TABLE `fichiers_drive` (
    `id` VARCHAR(191) NOT NULL,
    `interventionId` VARCHAR(191) NULL,
    `devisId` VARCHAR(191) NULL,
    `chantierId` VARCHAR(191) NULL,
    `fichierId` VARCHAR(191) NOT NULL,
    `nom` VARCHAR(255) NOT NULL,
    `typeMime` VARCHAR(191) NOT NULL,
    `url` VARCHAR(1000) NOT NULL,
    `icone` VARCHAR(500) NULL,
    `parNom` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `fichiers_drive_interventionId_fichierId_key`(`interventionId`, `fichierId`),
    UNIQUE INDEX `fichiers_drive_devisId_fichierId_key`(`devisId`, `fichierId`),
    UNIQUE INDEX `fichiers_drive_chantierId_fichierId_key`(`chantierId`, `fichierId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `fichiers_drive` ADD CONSTRAINT `fichiers_drive_interventionId_fkey` FOREIGN KEY (`interventionId`) REFERENCES `interventions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fichiers_drive` ADD CONSTRAINT `fichiers_drive_devisId_fkey` FOREIGN KEY (`devisId`) REFERENCES `devis`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fichiers_drive` ADD CONSTRAINT `fichiers_drive_chantierId_fkey` FOREIGN KEY (`chantierId`) REFERENCES `chantiers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

