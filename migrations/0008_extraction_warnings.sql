-- Preserve warning history on each immutable extraction revision, encrypted like field evidence.
-- Existing rows remain NULL: absence means historical warnings were not captured, not no warnings.
ALTER TABLE extractions ADD COLUMN cipher_warnings TEXT;
