-- Which alerts a person gets. Empty (null) = the ones that fit the account type.
ALTER TABLE users ADD COLUMN alerts text[];
