-- AlterTable
ALTER TABLE `contrats` ADD COLUMN `dateDernierPassage` DATE NULL,
    ADD COLUMN `devisId` VARCHAR(191) NULL,
    ADD COLUMN `dureeMois` INTEGER NULL,
    ADD COLUMN `nombrePassages` INTEGER NULL;

-- CreateTable
CREATE TABLE `contrats_passages` (
    `id` VARCHAR(191) NOT NULL,
    `contratId` VARCHAR(191) NOT NULL,
    `ordre` INTEGER NOT NULL,
    `datePrevue` DATE NULL,
    `montantHT` DECIMAL(12, 2) NULL,

    INDEX `contrats_passages_contratId_idx`(`contratId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `contrats_devisId_idx` ON `contrats`(`devisId`);

-- AddForeignKey
ALTER TABLE `contrats` ADD CONSTRAINT `contrats_devisId_fkey` FOREIGN KEY (`devisId`) REFERENCES `devis`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `contrats_passages` ADD CONSTRAINT `contrats_passages_contratId_fkey` FOREIGN KEY (`contratId`) REFERENCES `contrats`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

