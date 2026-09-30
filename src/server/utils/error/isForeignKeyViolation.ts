import { InfrastructureErrorCode } from '@/common/constants/error-codes';

/**
 * Detects a foreign-key violation from either query path:
 *
 *  - model operations: prisma P2003, which the prisma client extension wraps in
 *    an InfrastructureError with the raw error as cause.
 *  - raw / TypedSQL queries: not covered by the extension, so the prisma error
 *    arrives unwrapped as P2010 ("raw query failed"), with the driver adapter's
 *    ForeignKeyConstraintViolation in its meta.
 */
export function isForeignKeyViolation(error: unknown): boolean {
    if (!error || typeof error !== 'object' || !('code' in error)) {
        return false;
    }

    if (error.code === InfrastructureErrorCode.DB_CONSTRAINT_VIOLATION) {
        const cause = 'cause' in error ? error.cause : undefined;

        return (
            !!cause &&
            typeof cause === 'object' &&
            'code' in cause &&
            cause.code === 'P2003'
        );
    }

    if (error.code === 'P2010') {
        const meta = 'meta' in error ? error.meta : undefined;

        const driverError =
            meta && typeof meta === 'object' && 'driverAdapterError' in meta
                ? meta.driverAdapterError
                : undefined;

        const cause =
            driverError &&
            typeof driverError === 'object' &&
            'cause' in driverError
                ? driverError.cause
                : undefined;

        return (
            !!cause &&
            typeof cause === 'object' &&
            'kind' in cause &&
            cause.kind === 'ForeignKeyConstraintViolation'
        );
    }

    return false;
}
