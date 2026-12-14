/**
 * Sidecar capability discovery (contract v2).
 *
 * Queries a language sidecar's `getCapabilities` op once and caches the result,
 * so the IDE can adapt to what each runtime actually supports instead of
 * hardcoding per-profile op names. See `docs/sidecar-contract-v2.md`.
 *
 * Both sidecars are supported transparently:
 *  - v2 flat shape: `diagnostic.{protocolVersion, supportedOps[(bare canonical)], features}`.
 *  - legacy nested shape: `diagnostic.capabilities.{supportedOps[(prefixed)], …}` —
 *    the `<prefix>.` is stripped and legacy names are folded to canonical.
 * A sidecar that sends both is read from both.
 */

import { invokeSidecarOp } from './sidecar-graph-export.js';

export interface SidecarCapabilities {
  /** Contract protocol version (1 = legacy, 2 = canonical). */
  protocolVersion: number;
  /** Canonical, bare (no-prefix) op names the sidecar actually handles. */
  supportedOps: Set<string>;
  /** Declared feature flags (sourceTruthEdits, stableIds, checkConnection, …). */
  features: Record<string, boolean>;
  /**
   * The kinds of edge the sidecar's `connect` can make, when a connection is
   * more than one thing (`diagnostic.edgeRoles`, `[{ id, label, description? }]`).
   * Absent or empty: a connection is one thing, and `connect` is sent without
   * a role. Present: the create-edge handler asks which, and sends `args.role`.
   */
  edgeRoles?: SidecarEdgeRole[];
}

/** One kind of edge a sidecar's `connect` can make. */
export interface SidecarEdgeRole {
  id: string;
  label: string;
  description?: string;
}

/** `diagnostic.edgeRoles` as the sidecar wrote it, else nothing: an entry
 *  without a non-empty string id is dropped, a missing label is the id. */
export function parseEdgeRoles(raw: unknown): SidecarEdgeRole[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SidecarEdgeRole[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { id, label, description } = item as Record<string, unknown>;
    if (typeof id !== 'string' || id.trim() === '') continue;
    out.push({
      id: id.trim(),
      label: typeof label === 'string' && label.trim() !== '' ? label.trim() : id.trim(),
      ...(typeof description === 'string' && description.trim() !== '' ? { description: description.trim() } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

interface CapabilityQueryOptions {
  sidecarCommand: string;
  sidecarOperationPrefix: string;
  /** Prefixes the sidecar's answer may name ops with besides that one. */
  acceptedOperationPrefixes?: readonly string[];
}

/** Legacy → canonical op name folding (mirrors each sidecar's own alias map). */
const LEGACY_TO_CANONICAL: Record<string, string> = {
  exportWorkflowGraph: 'exportGraph',
  exportNetworkGraph: 'exportGraph',
  connectPorts: 'connect',
  renameActor: 'renameNode',
  protocolContracts: 'getCapabilities',
};

/**
 * The canonical, bare name of a sidecar op, as `SidecarCapabilities.supportedOps`
 * holds it: the prefix of the product (or the first of its prefixes that the op
 * has) stripped, and a legacy name folded. With `ndf`, `ndf.createNode` and
 * `createNode` are both `createNode`. Another prefix is part of the name:
 * `view.createNode` is an op of its own, not `createNode`.
 */
export function canonicalSidecarOp(op: string, prefix: string | readonly string[] = []): string {
  const prefixes = typeof prefix === 'string' ? [prefix] : prefix;
  const own = prefixes.find((p) => p !== '' && op.startsWith(`${p}.`));
  const bare = own === undefined ? op : op.slice(own.length + 1);
  return LEGACY_TO_CANONICAL[bare] ?? bare;
}

const cache = new Map<string, Promise<SidecarCapabilities | undefined>>();

function prefixesOf(options: CapabilityQueryOptions): string[] {
  return [options.sidecarOperationPrefix, ...(options.acceptedOperationPrefixes ?? [])];
}

function cacheKey(options: CapabilityQueryOptions): string {
  return `${prefixesOf(options).join(',')}::${options.sidecarCommand}`;
}

/**
 * Parse a getCapabilities response (either contract shape) into the normalized
 * form. A sidecar that sends both lists does what either names: the two are
 * read together, so neither a short flat list nor a short nested one hides an
 * op. An entry that is not a string is no op; a list of none is no answer.
 * `prefix` is the prefix of the product's ops, or all of those it accepts.
 */
export function parseCapabilitiesDiagnostic(diagnostic: any, prefix: string | readonly string[]): SidecarCapabilities | undefined {
  if (!diagnostic || typeof diagnostic !== 'object') return undefined;
  const flatOps: unknown[] = Array.isArray(diagnostic.supportedOps) ? diagnostic.supportedOps : [];
  const nested = diagnostic.capabilities && typeof diagnostic.capabilities === 'object' ? diagnostic.capabilities : undefined;
  const nestedOps: unknown[] = Array.isArray(nested?.supportedOps) ? nested.supportedOps : [];
  const rawOps = [...flatOps, ...nestedOps].filter((o): o is string => typeof o === 'string' && o.trim() !== '');
  if (!rawOps.length) return undefined;
  const supportedOps = new Set(rawOps.map((o) => canonicalSidecarOp(o, prefix)));
  const features =
    diagnostic.features && typeof diagnostic.features === 'object'
      ? (diagnostic.features as Record<string, boolean>)
      : {};
  const protocolVersion =
    typeof diagnostic.protocolVersion === 'number'
      ? diagnostic.protocolVersion
      : typeof nested?.sidecarProtocolVersion === 'number'
        ? nested.sidecarProtocolVersion
        : 1;
  const edgeRoles = parseEdgeRoles(diagnostic.edgeRoles);
  return { protocolVersion, supportedOps, features, ...(edgeRoles ? { edgeRoles } : {}) };
}

/**
 * Query (and cache) the capabilities of the sidecar for a workflow file. Never
 * throws; returns undefined if the sidecar is unavailable or pre-v2 (no
 * getCapabilities). Cached per (prefixes, sidecarCommand) since capabilities are
 * a property of the binary, not the file. A refusal is kept too: a sidecar
 * without the op has none the next time either. An ask that got no answer is
 * not: the sidecar may be there the next time.
 */
export function getSidecarCapabilities(
  filePath: string,
  options: CapabilityQueryOptions
): Promise<SidecarCapabilities | undefined> {
  const key = cacheKey(options);
  const existing = cache.get(key);
  if (existing) return existing;
  const pending = (async () => {
    try {
      const res = await invokeSidecarOp(filePath, options, 'getCapabilities', {});
      if (res.ok && res.response) return parseCapabilitiesDiagnostic(res.response.diagnostic, prefixesOf(options));
      if (res.failure === 'rejected') return undefined;
    } catch {
      // no answer, below
    }
    cache.delete(key);
    return undefined;
  })();
  cache.set(key, pending);
  return pending;
}

/**
 * Whether the sidecar supports a canonical op. Defaults to `true` when
 * capabilities are unknown (pre-v2 sidecar) so behavior is never *more*
 * restrictive than before discovery existed.
 */
export async function sidecarSupportsOp(
  filePath: string,
  options: CapabilityQueryOptions,
  canonicalOp: string
): Promise<boolean> {
  const caps = await getSidecarCapabilities(filePath, options);
  if (!caps) return true;
  return caps.supportedOps.has(canonicalOp);
}
