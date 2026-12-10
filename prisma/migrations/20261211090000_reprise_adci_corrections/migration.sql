-- AlterTable
ALTER TABLE `devis` ADD COLUMN `etablissement` VARCHAR(60) NULL,
    ADD COLUMN `etatOrigine` VARCHAR(50) NULL,
    ADD COLUMN `statutOrigine` VARCHAR(30) NULL;

-- AlterTable
ALTER TABLE `factures` ADD COLUMN `etablissement` VARCHAR(60) NULL,
    ADD COLUMN `relanceOrigineLe` DATE NULL,
    ADD COLUMN `relanceOrigineNiveau` ENUM('R1', 'R2', 'R3', 'MD') NULL,
    ADD COLUMN `statutOrigine` VARCHAR(30) NULL,
    MODIFY `statut` ENUM('À valider', 'Validée', 'Annulée') NOT NULL DEFAULT 'À valider';

-- CreateTable
CREATE TABLE `correspondances_utilisateurs` (
    `nomOrigine` VARCHAR(191) NOT NULL,
    `utilisateurId` VARCHAR(191) NULL,
    `confirme` BOOLEAN NOT NULL DEFAULT false,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`nomOrigine`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `reglages` (
    `cle` VARCHAR(100) NOT NULL,
    `valeur` JSON NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`cle`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `correspondances_utilisateurs` ADD CONSTRAINT `correspondances_utilisateurs_utilisateurId_fkey` FOREIGN KEY (`utilisateurId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Relances bloquées tant que l'historique des relances ADCI n'est pas repris (la Direction les débloque)
INSERT INTO `reglages` (`cle`, `valeur`, `updatedAt`) VALUES ('relances.envoiBloque', 'true', NOW(3));
