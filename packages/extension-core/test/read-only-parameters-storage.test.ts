/**
 * A profile's read-only parameters (`storageOptions.readOnlyParameters`)
 * reach the server's runtime options as the profile gave them.
 */
import { describe, expect, it } from 'vitest';
import { composeStorageRuntimeOptions } from '../src/extension/diagram/profile-storage-options';

describe("a profile's read-only parameters", () => {
    it('reach the server as given', () => {
        const readOnlyParameters = () => [{ name: 'first', value: '2, 3' }];
        const options = composeStorageRuntimeOptions({
            storageOptions: { settingsNamespace: 'demo', operationPrefix: 'demo', readOnlyParameters }
        });
        expect(options?.readOnlyParameters).toBe(readOnlyParameters);
    });
});
