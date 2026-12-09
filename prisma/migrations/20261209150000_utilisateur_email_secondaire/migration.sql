-- Utilisateurs : second e-mail facultatif (pro + personnel), utilisable pour se connecter
-- AlterTable
ALTER TABLE `utilisateurs` ADD COLUMN `emailSecondaire` VARCHAR(191) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `utilisateurs_emailSecondaire_key` ON `utilisateurs`(`emailSecondaire`);
