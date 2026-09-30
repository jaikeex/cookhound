-- Record a recipe visit and trim the user's history to the newest N recipes
-- Parameters:
--   $1 :: int  – userId
--   $2 :: int  – recipeId
--   $3 :: int  – limit (maximum number of visited recipes kept per user)
--
-- 1. Upsert the visit, refreshing visited_at when the recipe was seen before.
-- 2. Delete everything except the visited recipe and the newest (limit - 1) others.
--    The DELETE runs on the statement's snapshot and cannot see the upserted row,
--    which is why the visited recipe is kept explicitly rather than ranked.

WITH visit AS (
    INSERT INTO user_visited_recipes (user_id, recipe_id, visited_at)
    VALUES ($1, $2, NOW() AT TIME ZONE 'UTC')
    ON CONFLICT (user_id, recipe_id) DO UPDATE
    SET visited_at = EXCLUDED.visited_at
    RETURNING recipe_id
), keep AS (
    SELECT recipe_id
    FROM user_visited_recipes
    WHERE user_id = $1 AND recipe_id <> $2
    ORDER BY visited_at DESC
    LIMIT $3 - 1
)
DELETE FROM user_visited_recipes
WHERE user_id = $1
    AND recipe_id <> $2
    AND recipe_id NOT IN (SELECT recipe_id FROM keep);
