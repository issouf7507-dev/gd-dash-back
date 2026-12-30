-- CreateTable
CREATE TABLE `devis_pdfs` (
    `id` VARCHAR(191) NOT NULL,
    `devisId` VARCHAR(191) NOT NULL,
    `nom` VARCHAR(191) NOT NULL,
    `fichier` VARCHAR(60) NOT NULL,
    `taille` INTEGER NOT NULL,
    `deposeLe` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `envoyeLe` DATETIME(3) NULL,
    `destinataires` JSON NOT NULL,

    INDEX `devis_pdfs_devisId_idx`(`devisId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `devis_pdfs` ADD CONSTRAINT `devis_pdfs_devisId_fkey` FOREIGN KEY (`devisId`) REFERENCES `devis`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
