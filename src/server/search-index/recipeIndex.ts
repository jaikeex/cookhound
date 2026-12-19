import { typesenseClient } from '@/server/integrations';
import { Logger } from '@/server/logger';
import type { Recipe, RecipeForDisplayDTO } from '@/common/types';
import { redisClient } from '@/server/integrations';
import { InfrastructureError } from '@/server/error';
import { InfrastructureErrorCode } from '@/common/constants/error-codes';
import { CACHE_TTL } from '@/server/db/model/model-cache';
import type { CollectionFieldSchema } from 'typesense/lib/Typesense/Collection';
import type { Client } from 'typesense';

const log = Logger.getInstance('recipe-index');

const COLLECTION_NAME = 'recipes';

/**
 * After a failed search, searches go straight to the db fallback for this long,
 * so a dead Typesense costs one timeout per process per cooldown, not one per request.
 */
const SEARCH_FAILURE_COOLDOWN_MS = 30_000;

//?—————————————————————————————————————————————————————————————————————————————————————————————?//
//?                                DECLARED TYPESENSE SCHEMA                                    ?//
///
//# Single source of truth for the recipe collection's Typesense schema. Both the create path
//# and the sync path read from this list, so adding a new field means editing THIS array only.
//#
//# This is additive only at runtime. Removing, renaming, or retyping a field is destructive and
//# must go through a manual reindex.
//# Also, id is a typesense reserved primary key. It must be declared on create but is never
//# returned by retrieve, and cannot be added or altered by the collection update, so
//# declaring it as reserved and skipping it on the sync path is the preferred approach.
///
//?—————————————————————————————————————————————————————————————————————————————————————————————?//

const RESERVED_FIELD_NAMES: ReadonlySet<string> = new Set(['id']);

const RECIPE_COLLECTION_FIELDS: CollectionFieldSchema[] = [
    { name: 'id', type: 'string' },
    { name: 'displayId', type: 'string' },
    { name: 'title', type: 'string' },
    { name: 'description', type: 'string', optional: true },
    { name: 'notes', type: 'string', optional: true },
    { name: 'ingredients', type: 'string[]', optional: true },
    { name: 'instructions', type: 'string[]', optional: true },
    { name: 'tags', type: 'string[]', optional: true },
    { name: 'rating', type: 'float', optional: true },
    { name: 'timesRated', type: 'int32', optional: true },
    { name: 'isFlagged', type: 'int32', optional: true },
    { name: 'time', type: 'int32', optional: true },
    { name: 'portionSize', type: 'int32', optional: true },
    { name: 'authorId', type: 'int32' },
    { name: 'imageUrl', type: 'string', optional: true }
];

//?—————————————————————————————————————————————————————————————————————————————————————————————?//
//?                                         ISFLAGGED                                           ?//
///
//# There is no need to save all recipe flags to the index. For start, the api should already
//# manage flagged recipes by deleting them from the index and keeping it up to date, but in case
//# any flagged recipe slips through, this field exists. Simply record whether the recipe has
//# any active flags. This is easier for the client to check when rendering lists and any additional
//# info can always be queried for later.
///
//?—————————————————————————————————————————————————————————————————————————————————————————————?//

interface RecipeDocument {
    id: string;
    displayId: string;
    title: string;
    description: string | null;
    notes: string | null;
    ingredients: string[];
    instructions: string[];
    tags: string[];
    rating: number | null;
    isFlagged: number;
    timesRated: number;
    time: number | null;
    portionSize: number | null;
    authorId: number;
    imageUrl: string | null;
}

class RecipeSearchIndex {
    private static instance: RecipeSearchIndex | null = null;
    private client: Client;
    private collectionReady: boolean = false;
    private readyPromise: Promise<void> | null = null;
    /** Searches skip Typesense (and fall back to the db) until this timestamp. */
    private searchUnavailableUntil: number = 0;

    private constructor() {
        this.client = typesenseClient.getClient();
    }

    static getInstance(): RecipeSearchIndex {
        if (!RecipeSearchIndex.instance) {
            RecipeSearchIndex.instance = new RecipeSearchIndex();
        }
        return RecipeSearchIndex.instance;
    }

    //~-----------------------------------------------------------------------------------------~//
    //$                                          CACHE                                          $//
    //~-----------------------------------------------------------------------------------------~//

    private generateSearchCacheKey(
        query: string,
        limit: number,
        offset: number
    ): string {
        return `typesense:recipe:search:${JSON.stringify({
            query: query.trim().toLowerCase(),
            limit,
            offset
        })}`;
    }

    private async cacheSearchQuery<T>(
        cacheKey: string,
        queryFn: () => Promise<T>,
        ttlInSeconds: number = CACHE_TTL.TTL_1
    ): Promise<T> {
        const startTime = Date.now();

        // Only redis failures are caught here. A failing queryFn must propagate
        // as is, running it again would just double the wait on a dead Typesense.
        try {
            const cachedResult = await redisClient.get<T>(cacheKey);

            if (cachedResult !== null) {
                const fetchTime = Date.now() - startTime;

                log.trace('Cache hit for search query', {
                    cacheKey,
                    fetchTime: `${fetchTime}ms`
                });

                return cachedResult;
            }

            log.trace('Cache miss for search query', { cacheKey });
        } catch (error: unknown) {
            log.error('Cache read failed for search query', error, {
                cacheKey
            });
        }

        const result = await queryFn();

        try {
            await redisClient.set(cacheKey, result, ttlInSeconds);
        } catch (error: unknown) {
            log.error('Cache write failed for search query', error, {
                cacheKey
            });
        }

        log.trace('Search query executed', {
            cacheKey,
            fetchTime: `${Date.now() - startTime}ms`
        });

        return result;
    }

    //~-----------------------------------------------------------------------------------------~//
    //$                              CREATE / RECONCILE COLLECTION                              $//
    //~-----------------------------------------------------------------------------------------~//

    /**
     * Ensures the Typesense recipe collection exists AND matches the schema declared.
     * On cold start this creates a fresh collection. On start against a live collection
     * that has drifted this issues a n update to add the missing fields.
     */
    async ensureCollectionReady(): Promise<void> {
        if (this.collectionReady) {
            return;
        }

        if (this.readyPromise) {
            return this.readyPromise;
        }

        this.readyPromise = this.reconcileCollection();

        try {
            await this.readyPromise;
            this.collectionReady = true;
        } finally {
            this.readyPromise = null;
        }
    }

    private async reconcileCollection(): Promise<void> {
        let collection: { fields?: unknown };

        try {
            collection = await this.client
                .collections(COLLECTION_NAME)
                .retrieve();
        } catch (error: unknown) {
            /**
             * This explicit check is needed to detect when the collection is not present in typesense.
             * The weird typing is on purpose: typesense error classes may be
             * duplicated across module instances, so the structural check is the reliable one.
             */
            const maybeTypesenseError = error as {
                httpStatus?: unknown;
                name?: unknown;
                code?: unknown;
            } | null;

            const isNotFound =
                maybeTypesenseError?.httpStatus === 404 ||
                maybeTypesenseError?.name === 'ObjectNotFound' ||
                maybeTypesenseError?.code === 404;

            if (isNotFound) {
                await this.createCollection();
                return;
            }

            log.error('Failed to retrieve Typesense collection', error);
            throw new InfrastructureError(
                InfrastructureErrorCode.TYPESENSE_COLLECTION_RETRIEVE_FAILED
            );
        }

        //———————————————————————————————————————————————————————————————————————————————————————//
        //                                    EMPTY RETRIEVE                                     //
        //
        // The sync fn would treat every declared field as missing and issue an update which
        // typesense rejects, because the primary id cannot be added again with update.
        //
        // Bail out of the execution explicitly here so that the error logs the actual issue
        // instead of the misleading sync failure.
        //———————————————————————————————————————————————————————————————————————————————————————//

        const fields = collection?.fields;

        if (!Array.isArray(fields) || fields.length === 0) {
            log.error(
                'Typesense retrieve returned a collection with no fields — refusing to reconcile',
                { collection }
            );
            throw new InfrastructureError(
                InfrastructureErrorCode.TYPESENSE_SCHEMA_SYNC_FAILED
            );
        }

        await this.syncCollectionSchema(fields as { name: string }[]);
    }

    private async createCollection(): Promise<void> {
        log.info('Typesense collection not found – creating…');

        try {
            await this.client.collections().create({
                name: COLLECTION_NAME,
                fields: RECIPE_COLLECTION_FIELDS
            });

            log.info('Typesense recipe collection created successfully');
        } catch (error: unknown) {
            /**
             * Throw the error here.
             * There is no reasonable reason for this to ever happen, and the collection will be
             * present already anyway, so failure here is some shitty magic that needs to be seen.
             */
            log.error('Failed to create Typesense collection', error);
            throw new InfrastructureError(
                InfrastructureErrorCode.TYPESENSE_COLLECTION_CREATE_FAILED
            );
        }
    }

    private async syncCollectionSchema(
        liveFields: { name: string }[]
    ): Promise<void> {
        const liveNames = new Set(liveFields.map((f) => f.name));

        const missing = RECIPE_COLLECTION_FIELDS.filter(
            (f) => !RESERVED_FIELD_NAMES.has(f.name) && !liveNames.has(f.name)
        );

        if (missing.length === 0) {
            return;
        }

        log.info('Typesense recipe collection schema drift detected', {
            added: missing.map((f) => f.name)
        });

        try {
            await this.client
                .collections(COLLECTION_NAME)
                .update({ fields: missing });

            log.info('Typesense recipe collection schema reconciled', {
                added: missing.map((f) => f.name)
            });
        } catch (error: unknown) {
            log.error(
                'Failed to sync Typesense recipe collection schema',
                error,
                { attempted: missing.map((f) => f.name) }
            );
            throw new InfrastructureError(
                InfrastructureErrorCode.TYPESENSE_SCHEMA_SYNC_FAILED
            );
        }
    }

    //~-----------------------------------------------------------------------------------------~//
    //$                                         MAPPING                                         $//
    //~-----------------------------------------------------------------------------------------~//

    private mapRecipeToDocument(recipe: Recipe): RecipeDocument {
        return {
            id: recipe.id.toString(),
            displayId: recipe.displayId,
            title: recipe.title,
            description: recipe.description ?? '',
            notes: recipe.notes ?? '',
            ingredients: recipe.ingredients?.map((i) => i.name) ?? [],
            instructions: recipe.instructions ?? [],
            tags: recipe.tags?.map((t) => t.name) ?? [],
            rating: recipe.rating ?? null,
            isFlagged: recipe.flags?.some((f) => f.active) ? 1 : 0,
            timesRated: recipe.timesRated ?? 0,
            time: recipe.time ?? null,
            portionSize: recipe.portionSize ?? null,
            authorId: recipe.authorId,
            imageUrl: recipe.imageUrl
        };
    }

    //~-----------------------------------------------------------------------------------------~//
    //$                                         UPSERT                                          $//
    //~-----------------------------------------------------------------------------------------~//

    async upsert(recipe: Recipe): Promise<void> {
        try {
            // Do not ever remove this.
            await this.ensureCollectionReady();

            await this.client
                .collections(COLLECTION_NAME)
                .documents()
                .upsert(this.mapRecipeToDocument(recipe));

            log.trace('Recipe indexed/updated in Typesense', {
                id: recipe.id
            });
        } catch (error: unknown) {
            log.error('Failed to upsert recipe document in Typesense', error, {
                id: recipe.id
            });
            throw new InfrastructureError(
                InfrastructureErrorCode.TYPESENSE_INDEX_UPDATE_FAILED
            );
        }
    }

    //~-----------------------------------------------------------------------------------------~//
    //$                                       REINDEX ONE                                       $//
    //~-----------------------------------------------------------------------------------------~//

    async reindexOne(recipe: Recipe): Promise<void> {
        log.trace('Reindexing single recipe in Typesense', {
            id: recipe.id,
            displayId: recipe.displayId
        });

        try {
            await this.client
                .collections(COLLECTION_NAME)
                .documents(recipe.id.toString())
                .update(this.mapRecipeToDocument(recipe));

            log.trace('Recipe reindexed successfully in Typesense', {
                id: recipe.id,
                displayId: recipe.displayId
            });
        } catch (error: unknown) {
            log.error('Failed to reindex recipe in Typesense', error, {
                id: recipe.id,
                displayId: recipe.displayId
            });
            throw new InfrastructureError(
                InfrastructureErrorCode.TYPESENSE_INDEX_UPDATE_FAILED
            );
        }
    }

    //~-----------------------------------------------------------------------------------------~//
    //$                                    SINGLE QUERY SEARCH                                  $//
    //~-----------------------------------------------------------------------------------------~//

    async searchSingleQuery(
        query: string,
        limit: number,
        offset: number
    ): Promise<RecipeForDisplayDTO[]> {
        const cacheKey = this.generateSearchCacheKey(query, limit, offset);

        return await this.cacheSearchQuery(cacheKey, async () => {
            if (Date.now() < this.searchUnavailableUntil) {
                log.trace('Typesense search skipped, recently failed', {
                    query
                });
                throw new InfrastructureError(
                    InfrastructureErrorCode.TYPESENSE_UNAVAILABLE
                );
            }

            try {
                await this.ensureCollectionReady();

                const page = Math.floor(offset / limit) + 1;

                const searchResult = await this.client
                    .collections<RecipeDocument>(COLLECTION_NAME)
                    .documents()
                    .search({
                        q: query,
                        query_by:
                            'title,description,notes,ingredients,instructions,tags',
                        sort_by: 'rating:desc,timesRated:desc',
                        prefix: true,
                        per_page: limit,
                        page
                    });

                const hits: RecipeForDisplayDTO[] = (searchResult.hits || [])
                    .filter((hit) => !hit.document.isFlagged)
                    .map((hit) => {
                        const doc = hit.document;
                        return {
                            // Typesense stores the primary id as a string;
                            // the DTO (and the rest of the app) uses a number.
                            id: Number(doc.id),
                            displayId: doc.displayId,
                            title: doc.title,
                            imageUrl: doc.imageUrl ?? '',
                            rating: doc.rating ?? null,
                            timesRated: doc.timesRated ?? 0,
                            time: doc.time ?? null,
                            portionSize: doc.portionSize ?? null
                        };
                    });

                return hits;
            } catch (error: unknown) {
                this.searchUnavailableUntil =
                    Date.now() + SEARCH_FAILURE_COOLDOWN_MS;

                log.error('Typesense search failed', error, {
                    query
                });
                throw new InfrastructureError(
                    InfrastructureErrorCode.TYPESENSE_SEARCH_FAILED
                );
            }
        });
    }

    //~-----------------------------------------------------------------------------------------~//
    //$                                    DELETE ONE DOCUMENT                                  $//
    //~-----------------------------------------------------------------------------------------~//

    async deleteOne(recipeId: number): Promise<void> {
        log.trace('Deleting recipe document in Typesense', {
            id: recipeId
        });

        try {
            await this.client
                .collections(COLLECTION_NAME)
                .documents(recipeId.toString())
                .delete();
        } catch (error: unknown) {
            // A document that is not in the index is already in the desired state.
            if (
                error &&
                typeof error === 'object' &&
                'httpStatus' in error &&
                error.httpStatus === 404
            ) {
                log.trace('Recipe document was not indexed', { id: recipeId });
                return;
            }

            log.error('Failed to delete recipe document in Typesense', error, {
                id: recipeId
            });
            throw new InfrastructureError(
                InfrastructureErrorCode.TYPESENSE_INDEX_UPDATE_FAILED
            );
        }

        log.trace('Recipe document deleted successfully in Typesense', {
            id: recipeId
        });
    }

    //~-----------------------------------------------------------------------------------------~//
    //$                                    DELETE ALL DOCUMENTS                                 $//
    //~-----------------------------------------------------------------------------------------~//

    async deleteAllDocuments(): Promise<void> {
        log.info('Deleting all documents in Typesense collection', {
            collectionName: COLLECTION_NAME
        });

        try {
            await this.client.collections(COLLECTION_NAME).delete();

            // Reset the collection ready flag here
            this.collectionReady = false;
            this.readyPromise = null;

            log.info(
                'All documents deleted successfully in Typesense collection',
                {
                    collectionName: COLLECTION_NAME
                }
            );
        } catch (error: unknown) {
            log.error(
                'Failed to delete all documents in Typesense collection',
                error,
                {
                    collectionName: COLLECTION_NAME
                }
            );
        }
    }
}

const recipeSearchIndex = RecipeSearchIndex.getInstance();
export { recipeSearchIndex, RecipeSearchIndex };
