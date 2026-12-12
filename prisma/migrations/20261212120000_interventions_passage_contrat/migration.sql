-- AlterTable
ALTER TABLE `interventions` ADD COLUMN `passageContrat` INTEGER NULL;

-- CreateIndex
CREATE UNIQUE INDEX `interventions_contratId_passageContrat_key` ON `interventions`(`contratId`, `passageContrat`);

