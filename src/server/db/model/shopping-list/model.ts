import type {
    ShoppingListDTO,
    ShoppingListIngredientPayload
} from '@/common/types';
import { prisma } from '@/server/integrations';
import { Logger } from '@/server/logger';
import { upsertShoppingListItems } from '@/server/db/generated/prisma/sql';

//|=============================================================================================|//

const log = Logger.getInstance('shopping-list-model');

//?—————————————————————————————————————————————————————————————————————————————————————————————?//
//?                                          NO CACHE                                           ?//
///
//# None of the queries in here should be cached, the shopping list needs to stay up to date
//# and synced all the times, dealing with that kind of invalidation logic as the features
//# here grow seems like a lot of headache i do not want to deal with... maybe later.
///
//?—————————————————————————————————————————————————————————————————————————————————————————————?//

class ShoppingListModel {
    //~=========================================================================================~//
    //$                                          QUERIES                                        $//
    //~=========================================================================================~//

    /**
     * Get the shopping list for a user, grouped by recipe. Recipe groups keep
     * the order of their first ingredient; ingredients keep their list order.
     * Query class -> C3
     */
    async getShoppingList(userId: number): Promise<ShoppingListDTO[]> {
        log.trace('Getting shopping list', { userId });

        const shoppingList = await prisma.shoppingListIngredient.findMany({
            where: { userId },
            select: {
                recipeId: true,
                ingredientId: true,
                quantity: true,
                marked: true,
                ingredient: { select: { name: true } },
                recipe: {
                    select: {
                        id: true,
                        displayId: true,
                        title: true,
                        portionSize: true
                    }
                }
            },
            orderBy: {
                ingredientOrder: 'asc'
            }
        });

        const groups = new Map<number, ShoppingListDTO>();

        for (const item of shoppingList) {
            let group = groups.get(item.recipeId);

            if (!group) {
                group = { recipe: item.recipe, ingredients: [] };
                groups.set(item.recipeId, group);
            }

            group.ingredients.push({
                recipeId: item.recipeId,
                id: item.ingredientId,
                name: item.ingredient.name,
                quantity: item.quantity,
                marked: item.marked
            });
        }

        return [...groups.values()];
    }

    //~=========================================================================================~//
    //$                                         MUTATIONS                                       $//
    //~=========================================================================================~//

    /**
     * Write class -> W1
     *
     * Adds all data to the current shopping list, updating if necessary.
     * Does not remove anything, only inserts or updates stuff.
     * Does NOT handle reordering.
     */
    async upsertShoppingList(
        userId: number,
        recipeId: number,
        data: ShoppingListIngredientPayload[]
    ): Promise<void> {
        log.trace('Creating/updating shopping list', {
            userId,
            recipeId,
            data
        });

        await prisma.$queryRawTyped(
            upsertShoppingListItems(userId, recipeId, this.toItemsParam(data))
        );
    }

    /**
     * Write class -> W1
     * Replaces all of a recipe's entries on the user's shopping list.
     */
    async replaceShoppingList(
        userId: number,
        recipeId: number,
        data: ShoppingListIngredientPayload[]
    ): Promise<void> {
        log.trace('Replacing shopping list', { userId, recipeId, data });

        const clear = prisma.shoppingListIngredient.deleteMany({
            where: { userId, recipeId }
        });

        if (data.length === 0) {
            await clear;
            return;
        }

        await prisma.$transaction([
            clear,
            prisma.$queryRawTyped(
                upsertShoppingListItems(
                    userId,
                    recipeId,
                    this.toItemsParam(data)
                )
            )
        ]);
    }

    /**
     * Delete the shopping list for a user
     * Write class -> W1
     */
    async deleteShoppingList(userId: number, recipeId?: number): Promise<void> {
        log.trace('Deleting shopping list', { userId, recipeId });
        await prisma.shoppingListIngredient.deleteMany({
            where: { userId, recipeId: recipeId ?? undefined }
        });
    }

    //~=========================================================================================~//
    //$                                      PRIVATE METHODS                                    $//
    //~=========================================================================================~//

    /**
     * Shape the payload for upsertShoppingListItems.sql.
     */
    private toItemsParam(data: ShoppingListIngredientPayload[]) {
        return {
            items: data.map((item) => ({
                id: item.id,
                quantity: item.quantity,
                ...(item.marked !== undefined && { marked: item.marked })
            }))
        };
    }
}

const shoppingListModel = new ShoppingListModel();
export default shoppingListModel;
