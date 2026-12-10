-- Mails reçus supprimés (indésirables) : la relève ne les réimporte pas
-- CreateTable
CREATE TABLE `mails_supprimes` (
    `messageId` VARCHAR(255) NOT NULL,
    `expediteur` VARCHAR(255) NOT NULL,
    `objet` VARCHAR(500) NOT NULL,
    `recuLe` DATETIME(3) NOT NULL,
    `supprimeParId` VARCHAR(191) NULL,
    `supprimeLe` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `mails_supprimes_supprimeLe_idx`(`supprimeLe`),
    PRIMARY KEY (`messageId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
