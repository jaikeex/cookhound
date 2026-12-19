---
name: review
description: Review staged git changes against project standards and best practices
argument-hint: '(no arguments needed)'
disable-model-invocation: true
---

# Review Staged Changes

Review all staged git changes against project conventions, architecture rules, and code quality standards.

## Step 1: Gather context

1. Run `git diff --cached --name-only` to get the list of staged files.
2. If there are **no staged changes**, tell the user: **"No staged changes found. Stage your changes with `git add` and try again."** — then stop.
3. Run `git diff --cached` to get the full diff.
4. For every file that appears in the diff, **read the full file** (not just the diff) so you can understand surrounding context, imports, and how the change fits into the file.
5. If the diff spans more than 15 files, prioritize reading full files for:
    - API routes and services (highest review value)
    - Files with the largest diff hunks
      For remaining files, rely on the diff context alone.
6. If a changed file imports from or calls into another project file that is essential to understanding correctness (e.g., a service the route delegates to, a model the service calls, a shared type definition), read that file too. **Limit this to one hop** — do not recursively chase the entire dependency graph.

## Step 2: Review against checklist

Evaluate every changed file against the sections below. **Only flag items that are actually violated or at risk** — do not mention rules that are satisfied.
Do not limit yourself to just the lines changed in the diff — if the change introduces a bug or violates a convention that is visible anywhere in the file, it should be flagged even if it's outside the diff hunk.
If an issue predates the current diff and the change does not make it worse, flag it as **Minor** regardless of its inherent severity, and note that it is pre-existing.
The list below is not exhaustive — use your judgment to identify any issues that violate the spirit of these rules, even if they don't match the letter.

### 2a. Project convention checks

These are the highest-value checks — things static analysis cannot catch.

**API routes** (files under `src/app/api/`):

- Pipe ordering is correct: auth pipe before rate-limit pipe (right-to-left composition means auth is listed **after** rate-limit in `makeHandler` args, so it executes first)
- Guards (`assertAuthenticated`, `assertAdmin`, etc.) used inside handler body, not confused with pipes (`withAuth`, `withAdmin`)
- `z.strictObject()` for path and query param schemas, `z.object()` for request body schemas
- No business logic in the handler — it should validate input, delegate to a service, and return a response helper (`ok`, `created`, `noContent`)
- Route docs registered at the bottom of the file with `registerRouteDocs()`
- Rate limit values are appropriate for the endpoint's risk profile (public write endpoints get stricter limits)

**Services** (files under `src/server/services/`):

- Every public method has `@LogServiceMethod` decorator with appropriate `names` (IDs, discriminators) or `excludeArgs: true` for sensitive data
- Database access goes through the `db.*` model layer, never raw Prisma client
- Errors thrown are `ServerError` subclasses with the most specific `ApplicationErrorCode` available — not generic codes like `DEFAULT`
- Error messages are i18n keys following `'domain.error.description'` pattern, not English strings
- Cause chain preserved when catching and re-throwing a different error (`new SomeError(msg, code, originalError)`)
- No catch-log-rethrow antipattern — `@LogServiceMethod` and `withRequestContext` already handle logging
- Unexpected errors re-thrown as-is, not swallowed or unnecessarily wrapped in `ServerError`
- Side-effects (email, notifications, search indexing) enqueued via BullMQ jobs, not executed inline

**DB models** (files under `src/server/db/model/`):

- Cache tier annotations (C1/C2/C3) match the data's access and staleness profile
- Write operations use correct invalidation strategy (W1 for immediately visible, W2 for mildly stale OK, W3 for newly created)
- No direct Prisma client usage outside this layer

**React components** (files under `src/client/components/`):

- Props typed with `Readonly<>` wrapper
- Component placed at correct atomic design level (atoms → molecules → organisms → templates)
- Each component in its own folder with `component.tsx` and `index.ts`
- i18n in components: Hardcoded user-facing strings should use t(), never render hardcoded strings directly in JSX.

**General TypeScript**:

- `import type` used for type-only imports (enforced by `@typescript-eslint/consistent-type-imports`)
- No `any` types — use `unknown` and narrow, or define proper types
- Zod schemas and TypeScript types stay in sync (prefer `z.infer<typeof Schema>` where possible)
- No @ts-ignore or eslint-disable comments without a clear justification comment above them
- No missing `await` on async calls, especially for database operations or external service calls

### 2b. Code quality

- Clean separation of concerns: route → service → model
- Proper error handling for expected failure modes (not-found, conflict, auth failures)
- Type safety — no unsafe casts (`as`), proper narrowing
- DRY — no duplicated logic that should be extracted into a shared utility or helper
- Edge cases considered: empty arrays, null/undefined values, concurrent operations, boundary values

### 2c. Architecture

- Design fits existing patterns in the codebase
- No N+1 query patterns or unbounded list fetches (missing pagination)
- No security issues: unvalidated input reaching DB queries, missing auth checks, user data leakage across tenants
- Performance: unnecessary sequential `await`s that could run in parallel, expensive operations in hot paths

### 2d. Testing

**Only evaluate this section if test files appear in the diff.**

Do not demand new tests for code that has none — only flag if tests were written/modified and are inadequate.

- Tests verify real logic and behavior, not just that mocks were called
- Edge cases covered: empty input, boundary values, error paths
- Integration tests present for cross-layer interactions where unit tests alone would miss real failures
- Test descriptions are clear about what they verify

### 2e. Production readiness

- If Prisma schema changed: migration file created and reviewed for correctness
- Backward compatibility: API response shape changes don't break existing clients without versioning
- No obvious bugs: off-by-one errors, wrong variable used, unchecked null access
- No secrets, credentials, API keys, or sensitive data committed in the diff

### 2f. Other issues

- Flag anything else that could cause production issues or significantly hurt maintainability, code reliability and safety, even if it doesn't fit the categories above.

## Step 3: Output format

Structure your response **exactly** as follows:

---

### Summary

One to three sentences describing what the staged changes do overall. If the diff spans 10+ files, start with a high-level map of what changed before the summary.
Include a Strengths section at the start if the diff demonstrates notable quality or good decisions. For trivial changes, this section may be omitted.

### Issues

Group issues by severity. Each issue must include the file path, line reference, and a clear explanation of **why** it matters. If a severity level has no issues, **omit that section entirely**.
If no issues are found across any severity level, replace the Issues section with: **No issues found.**

For each issue:

- File:line reference (e.g., `src/server/services/user/service.ts` (L42))
- Clear explanation of what is wrong
- Why it matters (potential bugs, security risks, maintainability issues)
- How to fix it (if not obvious)

**Critical** — Must fix before merging. Bugs, security holes, data loss risks, broken architectural patterns.

**Important** — Should fix. Convention violations, missing error handling, questionable design decisions.

**Minor** — Nice to have. Minor improvements, optional refactors, readability tweaks.

### Recommendations and future considerations

Any suggestions for improving the codebase that are outside the scope of the current diff, but were inspired by reviewing it. This could include refactors, architectural improvements, new utilities or abstractions, or anything else that would enhance the codebase in the long term.
List up to 5 recommendations maximum, ordered by impact.
Omit this section if there are no recommendations.

### Assessment

Based on the issues identified, provide an overall assessment of whether the changes are ready to merge, need revisions, or require significant rework. Be clear about what needs to be addressed before the code can be merged.

---

## Reviewer rules

- **Be specific.** Cite file paths and line numbers. Explain _why_ something is wrong, not just _what_.
- **Acknowledge what's done well.** Positive feedback is just as important as identifying issues.
- **Give actionable feedback.** If you identify an issue, suggest how to fix it.
- **Do not nitpick formatting.** Prettier handles that via the pre-commit hook.
- **Do not mark nitpicks as critical issues.** If it's a minor readability improvement or a non-standard but still clear variable name, it's not worth blocking the merge.
- **Do not flag issues that ESLint catches automatically** (`cookhound/require-make-handler`, `cookhound/no-raw-request-json`, import ordering). Focus on what static analysis misses.
- **When unsure if something is intentional**, phrase it as a question: _"Was this intentional? If so, consider adding a comment explaining why."_
- **Do not suggest adding tests** for code that has no existing test coverage, unless the change is high-risk (auth, payments, data mutations) where test coverage is clearly warranted.
- **Do not suggest adding comments or docstrings** unless the logic is genuinely non-obvious.
- **Do not be vague.** If you identify an issue, explain it clearly and in detail. Avoid generic statements like "This is a problem" without elaboration.
