/* eslint-disable @typescript-eslint/no-require-imports */
const path = require('node:path');

const HTTP_METHODS = new Set([
    'GET',
    'HEAD',
    'POST',
    'PUT',
    'PATCH',
    'DELETE',
    'OPTIONS'
]);

const isApiRouteFile = (filename = '') => {
    const normalized = path.normalize(filename).split(path.sep).join('/');
    return (
        normalized.includes('src/app/api/') &&
        /\/route\.[jt]sx?$/.test(normalized)
    );
};

const isMakeHandlerCall = (node) =>
    node?.type === 'CallExpression' &&
    node.callee.type === 'Identifier' &&
    node.callee.name === 'makeHandler';

const isUndefined = (node) =>
    node?.type === 'Identifier' && node.name === 'undefined';

/**
 * Accepts `makeHandler(...)`, and `cond ? makeHandler(...) : undefined`
 * (either branch order) for routes that exist only in some environments.
 */
const isAllowedHandler = (node) => {
    if (isMakeHandlerCall(node)) {
        return true;
    }

    if (node?.type !== 'ConditionalExpression') {
        return false;
    }

    const branches = [node.consequent, node.alternate];
    return (
        branches.some(isMakeHandlerCall) &&
        branches.every((b) => isMakeHandlerCall(b) || isUndefined(b))
    );
};

const exportedName = (specifier) =>
    specifier.exported.type === 'Identifier'
        ? specifier.exported.name
        : specifier.exported.value;

const requireMakeHandler = {
    meta: {
        type: 'problem',
        docs: {
            description:
                'Ensure every HTTP method exported from a Next.js API route is built with makeHandler().',
            recommended: 'error'
        },
        messages: {
            useMakeHandler:
                'Exported route handler {{method}} must be a makeHandler(...) call, which applies request context, the origin guard and error mapping.',
            noRawPipe:
                'Use makeHandler() factory instead of pipe() for route handlers.'
        },
        schema: []
    },
    create(context) {
        if (!isApiRouteFile(context.filename)) {
            return {};
        }

        const report = (node, method) =>
            context.report({
                node,
                messageId: 'useMakeHandler',
                data: { method }
            });

        return {
            ExportNamedDeclaration(node) {
                const { declaration } = node;

                // export function GET() {} / export async function GET() {}
                if (declaration?.type === 'FunctionDeclaration') {
                    const name = declaration.id?.name;
                    if (HTTP_METHODS.has(name)) {
                        report(declaration, name);
                    }
                    return;
                }

                // export const GET = ...
                if (declaration?.type === 'VariableDeclaration') {
                    for (const decl of declaration.declarations) {
                        const name =
                            decl.id.type === 'Identifier' ? decl.id.name : null;
                        if (
                            HTTP_METHODS.has(name) &&
                            !isAllowedHandler(decl.init)
                        ) {
                            report(decl, name);
                        }
                    }
                    return;
                }

                // export { handler as GET } / export { GET } from './x'
                for (const specifier of node.specifiers ?? []) {
                    const name = exportedName(specifier);
                    if (HTTP_METHODS.has(name)) {
                        report(specifier, name);
                    }
                }
            },
            // export * from './x' could re-export unchecked handlers
            ExportAllDeclaration(node) {
                report(node, '*');
            },
            // pipe() composed outside makeHandler, wherever it appears
            CallExpression(node) {
                if (
                    node.callee.type !== 'Identifier' ||
                    node.callee.name !== 'pipe'
                ) {
                    return;
                }

                for (let p = node.parent; p; p = p.parent) {
                    if (isMakeHandlerCall(p)) {
                        return;
                    }
                }

                context.report({ node, messageId: 'noRawPipe' });
            }
        };
    }
};

module.exports = requireMakeHandler;
