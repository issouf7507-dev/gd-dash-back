-- CreateTable
CREATE TABLE `articles` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(50) NOT NULL,
    `designation` VARCHAR(300) NOT NULL,
    `unite` VARCHAR(20) NULL,
    `prixAchat` DECIMAL(12, 3) NOT NULL DEFAULT 0,
    `pamp` DECIMAL(12, 3) NOT NULL DEFAULT 0,
    `stock` DECIMAL(12, 3) NOT NULL DEFAULT 0,
    `regroupement` VARCHAR(20) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `articles_code_key`(`code`),
    INDEX `articles_designation_idx`(`designation`),
    INDEX `articles_regroupement_idx`(`regroupement`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

