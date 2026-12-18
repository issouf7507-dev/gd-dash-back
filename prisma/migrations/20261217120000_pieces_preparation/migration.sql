-- CreateTable
CREATE TABLE `pieces_preparation` (
    `id` VARCHAR(191) NOT NULL,
    `preparationId` VARCHAR(191) NOT NULL,
    `nom` VARCHAR(255) NOT NULL,
    `type` VARCHAR(100) NOT NULL,
    `taille` INTEGER NOT NULL,
    `fichier` VARCHAR(255) NOT NULL,
    `ajouteParNom` VARCHAR(200) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `pieces_preparation_preparationId_idx`(`preparationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `pieces_preparation` ADD CONSTRAINT `pieces_preparation_preparationId_fkey` FOREIGN KEY (`preparationId`) REFERENCES `preparations_chantier`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

