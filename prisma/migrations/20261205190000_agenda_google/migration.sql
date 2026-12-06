-- CreateTable
CREATE TABLE `evenements_agenda` (
    `id` VARCHAR(191) NOT NULL,
    `source` VARCHAR(20) NOT NULL,
    `sourceId` VARCHAR(191) NOT NULL,
    `agendaId` VARCHAR(255) NOT NULL,
    `eventId` VARCHAR(255) NOT NULL,
    `empreinte` VARCHAR(64) NOT NULL,
    `synchroLe` DATETIME(3) NULL,
    `erreur` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `evenements_agenda_source_sourceId_key`(`source`, `sourceId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
