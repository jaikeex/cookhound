import { Logger, LogServiceMethod } from '@/server/logger';
import type { Cookbook } from '@/server/db/generated/prisma/client';
import type { CookbookForCreate } from './types';
import type { CookbookForCreatePayload, CookbookDTO } from '@/common/types';
import { assertAuthenticated } from '@/server/utils/reqwest/guards';
import { randomUUID } from 'crypto';
import db from '@/server/db/model';
import { NotFoundError, ServerError } from '@/server/error';
import {
    ApplicationErrorCode,
    InfrastructureErrorCode
} from '@/common/constants/error-codes';
import { isForeignKeyViolation } from '@/server/utils/error';
import {
    canListCookbook,
    canViewCookbook,
    createCookbookDTO,
    verifyCookbookOwnership
} from './utils';

//|=============================================================================================|//

const LOG_CONTEXT = 'cookbook-service';
const log = Logger.getInstance(LOG_CONTEXT);

/**
 * Manages cookbook operations and recipe-to-cookbook associations,
 * including ordering of both recipes within a cookbook and the cookbooks themselves.
 */
class CookbookService {
    static readonly LOG_CONTEXT = LOG_CONTEXT;

    /**
     * Retrieves a single cookbook by its database ID.
     *
     * @param id - Database ID of the cookbook.
     * @returns The cookbook DTO.
     * @throws {NotFoundError} If the cookbook does not exist.
     */
    @LogServiceMethod({ names: ['id'] })
    async getCookbookById(id: number): Promise<CookbookDTO> {
        const cookbook = await db.cookbook.getOneById(id);

        if (!cookbook) {
            log.warn('getCookbookById - cookbook not found', { id });
            throw new NotFoundError();
        }

        if (!canViewCookbook(cookbook)) {
            log.warn('getCookbookById - forbidden, treating as not found', {
                id
            });
            throw new NotFoundError();
        }

        const cookbookDTO = createCookbookDTO(cookbook);

        return cookbookDTO;
    }

    /**
     * Retrieves a single cookbook by its public-facing display ID.
     *
     * @param displayId - Public UUID used in cookbook URLs.
     * @returns The cookbook DTO.
     * @throws {NotFoundError} If the cookbook does not exist.
     */
    @LogServiceMethod({ names: ['displayId'] })
    async getCookbookByDisplayId(displayId: string): Promise<CookbookDTO> {
        const cookbook = await db.cookbook.getOneByDisplayId(displayId);

        if (!cookbook) {
            throw new NotFoundError();
        }

        if (!canViewCookbook(cookbook)) {
            throw new NotFoundError();
        }

        return createCookbookDTO(cookbook);
    }

    /**
     * Retrieves all cookbooks owned by a specific user.
     *
     * @param ownerId - Database ID of the cookbook owner.
     * @returns List of cookbook DTOs (may be empty).
     */
    @LogServiceMethod({ names: ['ownerId'] })
    async getCookbooksByOwnerId(ownerId: number): Promise<CookbookDTO[]> {
        const cookbooks = await db.cookbook.getManyByOwnerId(ownerId);

        return cookbooks
            .filter((cookbook) => canListCookbook(cookbook))
            .map((cookbook) => createCookbookDTO(cookbook));
    }

    /**
     * Creates a new cookbook owned by the authenticated user.
     *
     * @param payload - Cookbook data: title, description, and visibility.
     * @returns The raw Prisma cookbook record.
     * @throws {AuthErrorUnauthorized} If the caller is not authenticated.
     */
    @LogServiceMethod({ names: ['payload'] })
    async createCookbook(payload: CookbookForCreatePayload): Promise<Cookbook> {
        const userId = assertAuthenticated();

        const displayId = randomUUID();

        const cookbookForCreate: CookbookForCreate = {
            displayId,
            ownerId: userId,
            title: payload.title,
            description: payload.description,
            visibility: payload.visibility
        };

        const cookbook = await db.cookbook.createOne(cookbookForCreate);

        return cookbook;
    }

    /**
     * Deletes a cookbook. Only the owner may delete it.
     *
     * @param cookbookId - Database ID of the cookbook to delete.
     * @throws {AuthErrorForbidden} If the caller is not the cookbook owner.
     */
    @LogServiceMethod({ names: ['cookbookId'] })
    async deleteCookbook(cookbookId: number): Promise<void> {
        await verifyCookbookOwnership(cookbookId);

        await db.cookbook.deleteOne(cookbookId);
    }

    /**
     * Adds a recipe to a cookbook. Returns { success: false } instead of
     * throwing if the recipe is already in the cookbook (constraint violation).
     *
     * @param cookbookId - Database ID of the target cookbook.
     * @param recipeId - Database ID of the recipe to add.
     * @returns `{ success: true }` on insert, `{ success: false }` if already present.
     * @throws {AuthErrorForbidden} If the caller is not the cookbook owner.
     * @throws {NotFoundError} If the recipe does not exist.
     */
    @LogServiceMethod({ names: ['cookbookId', 'recipeId'] })
    async addRecipeToCookbook(
        cookbookId: number,
        recipeId: number
    ): Promise<{ success: boolean }> {
        await verifyCookbookOwnership(cookbookId);
        const userId = assertAuthenticated();

        try {
            await db.cookbook.addRecipeToCookbook(cookbookId, recipeId, userId);

            return { success: true };
        } catch (error: unknown) {
            // Cookbook existence is covered by the ownership check above, so a
            // FK violation here can only mean the recipe does not exist.
            if (isForeignKeyViolation(error)) {
                log.warn('addRecipeToCookbook - recipe not found', {
                    cookbookId,
                    recipeId
                });

                throw new NotFoundError(
                    'app.error.not-found',
                    ApplicationErrorCode.RECIPE_NOT_FOUND
                );
            }

            if (
                error instanceof ServerError &&
                error.code === InfrastructureErrorCode.DB_CONSTRAINT_VIOLATION
            ) {
                /**
                 * User tried to add a recipe to a cookbook that already contains it.
                 * This should be handled on the client, but if a request like this slips by,
                 * we should still return a success response. The route can handle it as it sees fit,
                 * the same goes for the client.
                 */

                return { success: false };
            }

            throw error;
        }
    }

    /**
     * Removes a recipe from a cookbook. Only the owner may modify the cookbook.
     *
     * @param cookbookId - Database ID of the cookbook.
     * @param recipeId - Database ID of the recipe to remove.
     * @throws {AuthErrorForbidden} If the caller is not the cookbook owner.
     */
    @LogServiceMethod({ names: ['cookbookId', 'recipeId'] })
    async removeRecipeFromCookbook(
        cookbookId: number,
        recipeId: number
    ): Promise<void> {
        await verifyCookbookOwnership(cookbookId);
        const userId = assertAuthenticated();

        await db.cookbook.removeRecipeFromCookbook(
            cookbookId,
            recipeId,
            userId
        );
    }

    /**
     * Replaces the recipe ordering within a cookbook.
     *
     * @param cookbookId - Database ID of the cookbook.
     * @param orderedRecipeIds - Recipe IDs in the desired display order.
     * @throws {AuthErrorForbidden} If the caller is not the cookbook owner.
     */
    @LogServiceMethod({ names: ['cookbookId', 'orderedRecipeIds'] })
    async reorderCookbookRecipes(
        cookbookId: number,
        orderedRecipeIds: number[]
    ): Promise<void> {
        await verifyCookbookOwnership(cookbookId);
        const userId = assertAuthenticated();

        await db.cookbook.reorderCookbookRecipes(
            cookbookId,
            orderedRecipeIds,
            userId
        );
    }

    /**
     * Replaces the display ordering of a user's own cookbooks.
     *
     * @param ownerId - Database ID of the cookbook owner.
     * @param orderedCookbookIds - Cookbook IDs in the desired display order.
     */
    @LogServiceMethod({ names: ['ownerId', 'orderedCookbookIds'] })
    async reorderOwnCookbooks(
        ownerId: number,
        orderedCookbookIds: number[]
    ): Promise<void> {
        await db.cookbook.reorderOwnCookbooks(ownerId, orderedCookbookIds);
    }
}

/**
 * Render-safe subset of CookbookService. serverData access points and rsc render paths
 * depend on this so that only allowed methods are in scope, and side effects
 * cannot be called by mistake.
 */
export interface CookbookReads {
    getCookbookByDisplayId(displayId: string): Promise<CookbookDTO>;
    getCookbooksByOwnerId(ownerId: number): Promise<CookbookDTO[]>;
}

export const cookbookService = new CookbookService();
export const cookbookReads: CookbookReads = cookbookService;
