/**
 * The key of the platform's local tool servers.
 *
 * The chat's agent reaches the product's tools and the diagram's own over HTTP
 * on a loopback port. Loopback keeps other machines out, not this one's other
 * programs and accounts, nor the pages of a browser running on it: a page can
 * send a request to a local port, and a tool that edits acts on the request
 * whether or not the page may read the answer. So each server makes a key as
 * it starts and serves only the requests that carry it. The key goes to the
 * agent in the `headers` of the server's descriptor: never in a URL, which
 * logs and error messages repeat, and never into a log.
 *
 * Two more checks stand before the key. An agent is not a browser, so a
 * request that names an `Origin` is refused; and the `Host` must be this
 * machine's, so that a name pointed at 127.0.0.1 is not enough.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** The names a loopback server answers to. */
const LOCAL_HOSTS: readonly string[] = ['127.0.0.1', 'localhost'];

/** A new key, from the system's random source: one for each server, each time it starts. */
export function newServerKey(): string {
    return randomBytes(32).toString('base64url');
}

/** The key that serves `scope` alone (a session's file), made from a server's own, which it does not give away. */
export function scopedServerKey(key: string, scope: string): string {
    return createHmac('sha256', key).update(scope).digest('base64url');
}

/** The headers a request with this key carries. */
export function serverKeyHeaders(key: string): Record<string, string> {
    return { Authorization: `Bearer ${key}` };
}

/** What a request says of where it comes from: its `Host`, `Origin` and `Authorization` headers. */
export interface RequestCredentials {
    host?: string | null;
    origin?: string | null;
    authorization?: string | null;
}

/** Why a request is not served: the HTTP status, and a line that says nothing of the key. */
export interface RequestRefusal {
    status: 401 | 403;
    reason: string;
}

/** Why a server with this key refuses a request, or `undefined` when it serves it. */
export function requestRefusal(key: string, request: RequestCredentials): RequestRefusal | undefined {
    if (request.origin !== undefined && request.origin !== null) {
        return { status: 403, reason: 'Requests from a web page are not served.' };
    }
    if (!LOCAL_HOSTS.includes(hostName(request.host))) {
        return { status: 403, reason: 'The request names another host.' };
    }
    const given = /^Bearer +(\S+)$/i.exec(request.authorization ?? '')?.[1];
    if (given === undefined || !sameText(given, key)) {
        return { status: 401, reason: 'The request does not carry the key of this server.' };
    }
    return undefined;
}

/** The name in a `Host` header without its port; empty when it has none. */
function hostName(host: string | null | undefined): string {
    try {
        return new URL(`http://${host ?? ''}`).hostname;
    } catch {
        return '';
    }
}

/** Compared in a time that says nothing of where two texts differ, nor of their lengths. */
function sameText(a: string, b: string): boolean {
    const digest = (text: string) => createHash('sha256').update(text).digest();
    return timingSafeEqual(digest(a), digest(b));
}
