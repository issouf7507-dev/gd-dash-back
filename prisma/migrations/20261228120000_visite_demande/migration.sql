-- Planning : visite d'une demande de devis reçue par mail, planifiée avant la création du devis
ALTER TABLE `demandes_mail`
    ADD COLUMN `visiteLe` DATE NULL,
    ADD COLUMN `visiteHeureDebut` VARCHAR(5) NULL,
    ADD COLUMN `visiteHeureFin` VARCHAR(5) NULL,
    ADD COLUMN `visiteParId` VARCHAR(191) NULL;

CREATE INDEX `demandes_mail_visiteLe_idx` ON `demandes_mail`(`visiteLe`);
CREATE INDEX `demandes_mail_visiteParId_idx` ON `demandes_mail`(`visiteParId`);

ALTER TABLE `demandes_mail` ADD CONSTRAINT `demandes_mail_visiteParId_fkey` FOREIGN KEY (`visiteParId`) REFERENCES `utilisateurs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
