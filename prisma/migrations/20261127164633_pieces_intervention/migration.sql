-- CreateTable
CREATE TABLE `pieces_intervention` (
    `id` VARCHAR(191) NOT NULL,
    `interventionId` VARCHAR(191) NOT NULL,
    `nom` VARCHAR(255) NOT NULL,
    `type` VARCHAR(100) NOT NULL,
    `taille` INTEGER NOT NULL,
    `fichier` VARCHAR(255) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `pieces_intervention_interventionId_idx`(`interventionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `pieces_intervention` ADD CONSTRAINT `pieces_intervention_interventionId_fkey` FOREIGN KEY (`interventionId`) REFERENCES `interventions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
