-- CreateTable
CREATE TABLE `correspondances_import` (
    `type` VARCHAR(40) NOT NULL,
    `colonnes` JSON NOT NULL,
    `parNom` VARCHAR(191) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`type`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

