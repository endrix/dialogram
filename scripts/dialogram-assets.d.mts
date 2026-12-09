/** One file of the contract: where it is in a Dialogram checkout, and where it goes in the folder of a product. */
export interface DialogramAssetCopy {
    from: string;
    /** Relative to the folder of the product. */
    to: string;
}

/** The Dialogram checkout this script is in. */
export const DIALOGRAM_ROOT: string;

/** Where each asset comes from in a Dialogram checkout, and where it goes in the folder of a product. */
export function dialogramAssetSources(dialogramRoot?: string): {
    stockClient: DialogramAssetCopy[];
    libavoidWeb: DialogramAssetCopy[];
    libavoidNode: DialogramAssetCopy[];
    license: DialogramAssetCopy[];
};

/** The one ELK server jar of a Dialogram checkout, and its license. Throws when it has none, or several. */
export function elkServerJarOf(dialogramRoot?: string): { jar: string; name: string; license: string };

/**
 * Copy the assets a product ships into its folder `to`; only a file whose bytes changed is
 * written. Returns the files of the product the call wrote or found as they were, relative to `to`.
 */
export function copyDialogramAssets(options: {
    /** The folder of the product (its `extensionUri`). */
    to: string;
    /** The Dialogram checkout; this script's, by default. */
    dialogramRoot?: string;
    /** The stock webview client, for a product with no client of its own. */
    stockClient?: boolean;
    /** The edge router, for the webview and the host; true by default. */
    libavoid?: boolean;
    /** Where the ELK server jar goes, relative to `to`, as the profile names it; none by default. */
    elkServerJar?: string | false;
    /** The platform's license; true by default. */
    license?: boolean;
}): string[];
