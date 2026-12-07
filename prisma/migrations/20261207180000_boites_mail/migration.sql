-- Trois nouvelles boîtes de mails : règlements clients, relances de devis, comptes rendus de chantier
ALTER TABLE `demandes_mail` MODIFY `boite` ENUM('Devis', 'Intervention', 'Chantier', 'Facture', 'Règlement', 'Relance devis', 'CR chantier') NULL;
