import { InfrastructureErrorCode } from '@/common/constants/error-codes';

/**
 * Detects a foreign-key violation (prisma P2003), which the prisma client
 * extension wraps in an InfrastructureError with the raw error as cause.
 */
export function isForeignKeyViolation(error: unknown): boolean {
    if (
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== InfrastructureErrorCode.DB_CONSTRAINT_VIOLATION ||
        !('cause' in error)
    ) {
        return false;
    }

    const cause = error.cause;

    return (
        !!cause &&
        typeof cause === 'object' &&
        'code' in cause &&
        cause.code === 'P2003'
    );
}
