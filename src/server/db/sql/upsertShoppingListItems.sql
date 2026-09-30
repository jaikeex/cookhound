-- Upsert a batch of shopping list items for one recipe in a single statement
-- Parameters:
--   $1 :: int    – userId
--   $2 :: int    – recipeId
--   $3 :: jsonb  – { "items": [{ "id": int, "quantity": text | null, "marked"?: bool }] }
--
-- 1. Deduplicate the input by ingredient id (last occurrence wins), keeping its position.
-- 2. Resolve final values against the existing rows: a null quantity or a missing
--    marked flag keeps the stored value.
-- 3. New items are appended after the recipe's current max order, in input order
--    (gaps are fine). Existing items keep their order.
-- 4. Rows whose values do not change are left untouched.
WITH input AS (
    SELECT DISTINCT ON ((e.item ->> 'id')::int)
        (e.item ->> 'id')::int AS ingredient_id,
        e.item ->> 'quantity' AS quantity,
        (e.item ->> 'marked')::boolean AS marked,
        e.ord
    FROM jsonb_array_elements($3::jsonb -> 'items') WITH ORDINALITY AS e(item, ord)
    ORDER BY (e.item ->> 'id')::int, e.ord DESC
), tail AS (
    SELECT COALESCE(MAX(ingredient_order), 0) AS max_order
    FROM shopping_list_ingredients
    WHERE user_id = $1 AND recipe_id = $2
)
INSERT INTO shopping_list_ingredients (
    user_id,
    recipe_id,
    ingredient_id,
    quantity,
    marked,
    ingredient_order
)
SELECT
    $1,
    $2,
    i.ingredient_id,
    COALESCE(i.quantity, s.quantity),
    COALESCE(i.marked, s.marked, false),
    COALESCE(s.ingredient_order, tail.max_order + i.ord)
FROM input i
CROSS JOIN tail
LEFT JOIN shopping_list_ingredients s
    ON s.user_id = $1
    AND s.recipe_id = $2
    AND s.ingredient_id = i.ingredient_id
ON CONFLICT (user_id, ingredient_id, recipe_id) DO UPDATE
SET quantity = EXCLUDED.quantity,
    marked = EXCLUDED.marked
WHERE (shopping_list_ingredients.quantity, shopping_list_ingredients.marked)
    IS DISTINCT FROM (EXCLUDED.quantity, EXCLUDED.marked);
