/** One file of the contract: where it is (a Dialogram checkout, or an installed package), and where it goes in the folder of a product. */
export interface DialogramAssetCopy {
    from: string;
    /** Relative to the folder of the product. */
    to: string;
}

/** The Dialogram checkout this file is in, or undefined when it is installed from the `@dialogram/build` package. */
export const DIALOGRAM_ROOT: string | undefined;

/**
 * Where each asset comes from, and where it goes in the folder of a product: from a Dialogram
 * checkout (this file's, by default), or, with none, from the packages installed for `from`.
 */
export function dialogramAssetSources(dialogramRoot?: string, from?: string): {
    stockClient: DialogramAssetCopy[];
    libavoidWeb: DialogramAssetCopy[];
    libavoidNode: DialogramAssetCopy[];
    license: DialogramAssetCopy[];
};

/**
 * The one ELK server jar of a Dialogram checkout, or of the installed `@dialogram/diagram-server`
 * (resolved from `from`) with no checkout, and its license. Throws when there is none, or several.
 */
export function elkServerJarOf(dialogramRoot?: string, from?: string): { jar: string; name: string; license: string };

/**
 * Throws when the stock client built in a Dialogram checkout is older than a source it is built
 * from: a file under `src` of `@dialogram/diagram-client`, or of an `@dialogram` package it depends
 * on, directly or through another (editor files aside). A client not built at all passes:
 * `copyDialogramAssets` says what to do then. Throws too when a package lists an `@dialogram`
 * package the checkout does not have. With no checkout, there is nothing to compare.
 */
export function assertStockClientFresh(dialogramRoot?: string): void;

/**
 * Copy the assets a product ships into its folder `to`; only a file whose bytes changed is
 * written. Returns the files of the product the call wrote or found as they were, relative to `to`.
 */
export function copyDialogramAssets(options: {
    /** The folder of the product (its `extensionUri`). */
    to: string;
    /** The Dialogram checkout; this file's, by default. With none, the packages installed for `to`. */
    dialogramRoot?: string;
    /** The stock webview client, for a product with no client of its own. Refused when older than its sources. */
    stockClient?: boolean;
    /** The edge router, for the webview and the host; true by default. */
    libavoid?: boolean;
    /**
     * Where the ELK server jar goes, relative to `to`, as the profile names it; none by default.
     * A name with a version (`elk-server-<version>….jar`) must be the name of the jar there.
     */
    elkServerJar?: string | false;
    /** The platform's license; true by default. */
    license?: boolean;
}): string[];
