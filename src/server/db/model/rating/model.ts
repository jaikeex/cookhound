import { CACHE_TAGS, invalidateTags } from '@/server/db/model/model-cache';
import { NotFoundError } from '@/server/error';
import { ApplicationErrorCode } from '@/common/constants/error-codes';
import { prisma } from '@/server/integrations';
import { Logger } from '@/server/logger';
import { lockRecipeForUpdate } from '@/server/db/generated/prisma/sql';

//|=============================================================================================|//

const log = Logger.getInstance('rating-model');

class RatingModel {
    //~=========================================================================================~//
    //$                                          QUERIES                                        $//
    //~=========================================================================================~//

    //?—————————————————————————————————————————————————————————————————————————————————————————?//
    //?                                     NO CACHING HERE                                     ?//
    ///
    //# None of these queries are cached on purpose.
    //# The recalculation of the average rating on every user input and also the checks for
    //# wheter a user has already rated would require almost constant cache invalidations,
    //# which would defeat the whole purpose.
    //#
    //# Caching might make sense for additional queries in the future...
    ///
    //?—————————————————————————————————————————————————————————————————————————————————————————?//

    /**
     * Count all ratings in existence.
     * Query class -> C3
     */
    async countAll(): Promise<number> {
        log.trace('Counting ratings');

        return prisma.rating.count();
    }

    //~=========================================================================================~//
    //$                                         MUTATIONS                                       $//
    //~=========================================================================================~//

    /**
     * Creates or replaces the user's rating of a recipe and recalculates the
     * recipe's average rating and rating count.
     * Write class -> W1
     */
    async upsertOne(
        userId: number,
        recipeId: number,
        rating: number
    ): Promise<{ rating: number | null; timesRated: number }> {
        log.trace('Upserting rating', { userId, recipeId, rating });

        const recipe = await prisma.$transaction(async (tx) => {
            const locked = await tx.$queryRawTyped(
                lockRecipeForUpdate(recipeId)
            );

            if (locked.length === 0) {
                throw new NotFoundError(
                    'app.error.not-found',
                    ApplicationErrorCode.RECIPE_NOT_FOUND
                );
            }

            await tx.rating.upsert({
                where: { unique_recipe_user: { recipeId, userId } },
                create: { recipeId, userId, rating },
                update: { rating }
            });

            const aggregate = await tx.rating.aggregate({
                where: { recipeId },
                _avg: { rating: true },
                _count: { _all: true }
            });

            return tx.recipe.update({
                where: { id: recipeId },
                data: {
                    rating: aggregate._avg.rating,
                    timesRated: aggregate._count._all
                },
                select: {
                    displayId: true,
                    authorId: true,
                    rating: true,
                    timesRated: true
                }
            });
        });

        await invalidateTags([
            CACHE_TAGS.recipe.entity(recipeId),
            CACHE_TAGS.recipe.byDisplayId(recipe.displayId),
            CACHE_TAGS.recipe.ownedBy(recipe.authorId),
            CACHE_TAGS.cookbook.containsRecipe(recipeId)
        ]);

        return {
            rating: recipe.rating === null ? null : Number(recipe.rating),
            timesRated: recipe.timesRated
        };
    }

    //~=========================================================================================~//
    //$                                      PRIVATE METHODS                                    $//
    //~=========================================================================================~//
}

const ratingModel = new RatingModel();
export default ratingModel;
