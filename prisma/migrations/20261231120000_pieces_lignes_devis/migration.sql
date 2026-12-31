-- AlterTable
ALTER TABLE `devis_lignes` ADD COLUMN `pieces` JSON NULL;

-- CreateTable
CREATE TABLE `pieces_lignes_devis` (
    `id` VARCHAR(191) NOT NULL,
    `nom` VARCHAR(255) NOT NULL,
    `type` VARCHAR(100) NOT NULL,
    `taille` INTEGER NOT NULL,
    `fichier` VARCHAR(255) NOT NULL,
    `ajouteParId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

