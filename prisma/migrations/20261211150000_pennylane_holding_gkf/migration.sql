-- 604500000 Holding GKF : frais de holding, classés en Frais généraux comme dans le budget (et non en Sous-traitance
-- avec la règle générale 604). INSERT IGNORE : un classement déjà choisi pour ce compte dans l'application est gardé.
INSERT IGNORE INTO `classement_comptes` (`compte`, `poste`, `libelle`, `updatedAt`) VALUES
    ('604500000', 'Frais généraux', 'Holding GKF (frais de holding)', CURRENT_TIMESTAMP(3));
