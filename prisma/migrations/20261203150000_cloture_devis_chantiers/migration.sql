-- Clôture d'un devis : « Facturé » ou « Terminé » (l'enum est partagé avec les interventions)
ALTER TABLE `devis` MODIFY `statutADCI` ENUM('Non traité', 'En attente validation', 'Validé', 'Envoyé', 'Transféré', 'À venir', 'Annulé', 'Facturé', 'Terminé') NOT NULL DEFAULT 'Non traité';
ALTER TABLE `interventions` MODIFY `statutADCI` ENUM('Non traité', 'En attente validation', 'Validé', 'Envoyé', 'Transféré', 'À venir', 'Annulé', 'Facturé', 'Terminé') NOT NULL DEFAULT 'Non traité';

-- Chantier clôturé : n'apparaît plus dans la liste des chantiers
ALTER TABLE `chantiers` MODIFY `statut` ENUM('À venir', 'En attente signature', 'En cours', 'En stand-by', 'Terminé', 'Annulé', 'Clôturé') NOT NULL DEFAULT 'À venir';
