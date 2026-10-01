-- Lock a recipe row for the rest of the current transaction
-- Parameters:
--   $1 :: int    – id (internal recipe identifier)
--
-- Returns the id when the recipe exists, no rows otherwise.
-- Concurrent transactions locking the same recipe wait until this one commits.
SELECT
    r.id
FROM
    recipes r
WHERE
    r.id = $1
FOR UPDATE;
