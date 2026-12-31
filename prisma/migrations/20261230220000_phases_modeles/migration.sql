-- CreateTable
CREATE TABLE `phases_modeles` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(50) NOT NULL,
    `designation` VARCHAR(300) NOT NULL,
    `famille` VARCHAR(60) NULL,
    `lignes` JSON NOT NULL,
    `sansTexte` INTEGER NOT NULL DEFAULT 0,
    `modifieLe` DATETIME(3) NULL,
    `modifiePar` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `phases_modeles_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
