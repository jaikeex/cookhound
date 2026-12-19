import { BaseJob } from '@/server/queues/BaseJob';
import { queueManager } from '@/server/queues/QueueManager';
import { JOB_NAMES, QUEUE_NAMES } from '@/server/queues/jobs/names';
import { SYNC_QUEUE_OPTIONS } from './constants';
import { Logger } from '@/server/logger';
import type { Job } from 'bullmq';
import type { Recipe } from '@/common/types';
import { NotFoundError } from '@/server/error';
import { recipeSearchIndex } from '@/server/search-index/recipeIndex';
import { recipeService } from '@/server/services/recipe/service';

const log = Logger.getInstance('recipe-index-sync-job');

type SyncRecipeIndexJobData = {
    recipeId: number;
};

//?—————————————————————————————————————————————————————————————————————————————————————————————?//
//?                                    STATE BASED, NOT EVENT BASED                             ?//
///
//# The job carries only the recipe id and syncs the index to whatever the db holds when it
//# runs: upsert a live recipe, remove a deleted or flagged one. Any number of syncs for the
//# same recipe therefore converge on the latest state, and a retried job never writes
//# outdated data. Concurrency stays at 1 so that two syncs of one recipe cannot read
//# different states and finish in the opposite order.
///
//?—————————————————————————————————————————————————————————————————————————————————————————————?//

class SyncRecipeIndexJob extends BaseJob<SyncRecipeIndexJobData> {
    static jobName = JOB_NAMES.SYNC_RECIPE_INDEX;
    static queueName = QUEUE_NAMES.SEARCH_SYNC;
    static queueOptions = SYNC_QUEUE_OPTIONS;
    static concurrency = 1;

    async handle(job: Job<SyncRecipeIndexJobData>): Promise<void> {
        const { recipeId } = job.data;

        let recipe: Recipe | null = null;

        try {
            recipe = await recipeService.getRecipeById(recipeId);
        } catch (error: unknown) {
            if (!(error instanceof NotFoundError)) {
                throw error;
            }
        }

        // The service only sets flags when at least one of them is active.
        if (!recipe || recipe.flags?.length) {
            await recipeSearchIndex.deleteOne(recipeId);

            log.trace('handle - recipe removed from index', { recipeId });
            return;
        }

        await recipeSearchIndex.upsert(recipe);

        log.trace('handle - recipe upserted to index', { recipeId });
    }
}

queueManager.registerJob(new SyncRecipeIndexJob().getDefinition());
