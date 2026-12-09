-- Statut ADCI « En cours » (devis et interventions)
-- AlterTable
ALTER TABLE `devis` MODIFY `statutADCI` ENUM('Non traité', 'En cours', 'En attente validation', 'Validé', 'Envoyé', 'Transféré', 'À venir', 'Annulé', 'Facturé', 'Terminé') NOT NULL DEFAULT 'Non traité';

-- AlterTable
ALTER TABLE `interventions` MODIFY `statutADCI` ENUM('Non traité', 'En cours', 'En attente validation', 'Validé', 'Envoyé', 'Transféré', 'À venir', 'Annulé', 'Facturé', 'Terminé') NOT NULL DEFAULT 'Non traité';

