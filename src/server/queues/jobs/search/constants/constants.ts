export const QUEUE_NAME = 'search';

// No special queue-level options for now but the object is exported for future tweaks.
export const QUEUE_OPTIONS = {};

/**
 * Per-recipe index syncs get their own queue (and worker), otherwise they would wait
 * behind a running full reindex on the single concurrency search worker.
 */
export const SYNC_QUEUE_NAME = 'search-sync';

export const SYNC_QUEUE_OPTIONS = {
    defaultJobOptions: {
        attempts: 5,
        backoff: {
            type: 'exponential',
            delay: 5000
        },
        removeOnComplete: 10,
        removeOnFail: 50
    }
};
