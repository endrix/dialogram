/**
 * The light entry of the platform, `@dialogram/extension-core/lazy`: what a
 * product that bundles the platform (library mode) registers at activation,
 * so that the platform itself loads only when it is used
 * (`extension/lazy/lazy-platform.ts`).
 *
 * Nothing here imports GLSP, the diagram server or the chat: the product's
 * light bundle imports this module and no other of the platform's, and loads
 * the rest from its second bundle. `test/lazy-entry-light.test.ts` keeps it so.
 */
export { activateLazyPlatform, type LazyPlatformActivation, type LazyPlatformHandle } from './extension/lazy/lazy-platform-vscode';
export type { LazyPlatform, LazyPlatformState } from './extension/lazy/lazy-platform';
