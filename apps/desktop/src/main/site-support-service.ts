/**
 * SiteSupportService (D-134) — "supported sites" + per-URL pre-check, main side.
 *
 * WHAT IT OWNS
 *   - the catalog cache, keyed by ENGINE IDENTITY (path + version), so a
 *     self-update invalidates it by construction (`extractorCacheKey`);
 *   - the per-URL verdict cache, keyed by (URL, engine identity) with the
 *     "never remember a transient failure" rule from §3.7;
 *   - the concurrency gates that keep a click-storm from spawning a dozen
 *     engines at once.
 *
 * WHAT IT MUST NEVER DO
 *   - invent a list. No engine capability ⇒ `ENGINE_UNAVAILABLE`, and the
 *     renderer says so. A shipped fallback list is indistinguishable from a
 *     correct one and is the exact failure §3.1 is written against.
 *   - block on anything but a settled `UNSUPPORTED`. Every other state passes
 *     through so the download remains the authority.
 *   - let a verdict leak a media URL: `UrlSupportResult` carries the caller's
 *     own URL string back plus a fixed-vocabulary reason, nothing else.
 *
 * WHERE IT SITS: main process, next to the other services. It talks to the
 * engine through the injected `SiteDiscovery` capability (never `electron`),
 * which keeps it L0-testable with a stub.
 */
import type {
  ExtractorCatalog, ExtractorCatalogResult, SpawnAbortSignal, UrlSupportResult, UrlSupportState,
} from '@ytvdlt/shared';
import {
  DEFAULT_PLUGIN_SIGNATURE, EXTRACTOR_CACHE_TTL_MS, extractorCacheKey, isCacheableSupport,
  isCatalogFresh, networkContextSignature, supportCacheKey, URL_PRECHECK_TIMEOUT_MS,
} from '@ytvdlt/shared';
import type { SiteDiscovery, UrlSupportCheckOptions } from '@ytvdlt/engine-ytdlp';
import { supportsSiteDiscovery } from '@ytvdlt/engine-ytdlp';

export interface SiteSupportLogger {
  warn(scope: string, message: string, detail?: Record<string, unknown>): Promise<void> | void;
  error(scope: string, message: string, detail?: Record<string, unknown>): Promise<void> | void;
}

export interface SiteSupportServiceOptions {
  /** The live engine object. Feature-detected, never assumed. */
  readonly engine: unknown;
  /**
   * Absolute path of that same engine — half of the cache identity.
   *
   * Passed in rather than read off the engine object: `DownloadEngine` is FROZEN
   * at five methods and carries no path, and the bootstrap already holds the
   * resolved absolute path it handed to the factory. Reading it from a second
   * source is how the catalog and the running binary drift apart.
   */
  readonly enginePath: string;
  /**
   * `--version` of that engine — the other half of the identity.
   *
   * Owned by the CALLER (bootstrap reads it once) so an engine self-update that
   * changes the binary is visible here as a changed string. A `''` return makes
   * every cached entry stale, which is the safe direction.
   */
  readonly engineVersion?: () => Promise<string> | string;
  /** Absolute bundled node.exe path; forwarded to the pre-check. */
  readonly jsRuntimePath: string;
  readonly clock: { nowEpochMs(): number; nowIso(): string };
  readonly logger?: SiteSupportLogger;
  /** Network context, resolved lazily so a config change is picked up. */
  readonly network?: () => {
    readonly proxy?: string;
    readonly cookiesFile?: string;
    readonly userAgent?: string;
  };
  readonly catalogTtlMs?: number;
  readonly verdictTtlMs?: number;
  /** Ceiling on distinct URL verdicts held at once (oldest inserted drops first). */
  readonly maxVerdicts?: number;
  /**
   * R1-02: the third component of the engine identity (§3.2 "插件环境").
   *
   * Defaults to `DEFAULT_PLUGIN_SIGNATURE` because this build never passes
   * `--plugin-dirs`; a future build that does MUST pass its own value, which
   * makes every catalog/verdict written by the other shape unreachable instead
   * of silently reused.
   */
  readonly pluginSignature?: string;
  /**
   * A2 (D-343): the credential seam. Absent = this build has no auth service,
   * and the pre-check keeps its exact pre-A2 behaviour (the config's own
   * `cookiesFile` is forwarded verbatim).
   */
  readonly auth?: SiteSupportAuthPort;
}

/** In-memory catalog slot: at most one engine identity is ever current. */
interface CatalogSlot {
  readonly key: string;
  readonly catalog: ExtractorCatalog;
  readonly fetchedAtMs: number;
}

interface VerdictSlot {
  readonly key: string;
  readonly result: UrlSupportResult;
  readonly atMs: number;
}

/** Default verdict cache size. A session realistically checks tens of URLs. */
const DEFAULT_MAX_VERDICTS = 200;
const DEFAULT_VERDICT_TTL_MS = 10 * 60 * 1000;

/**
 * T5 — the user moved on before the check finished. A VALUE, never an
 * exception (the fail-open contract), and never cacheable (§3.7 already
 * excludes CANCELLED from `isCacheableSupport`).
 */
function cancelledVerdict(url: string): UrlSupportResult {
  return {
    url, state: 'CANCELLED', extractor: '', cached: false,
    reason: 'pre-check cancelled by the user',
  };
}

/**
 * A2 (D-343) — the credentials this URL needs could not be produced.
 *
 * INDETERMINATE on purpose: the pre-check stays fail-open (it never blocks),
 * the answer is NOT cached (a later attempt with working credentials must ask
 * the engine again), and the reason never names a path or a cookie. Falling
 * back to legacy cookies or to an anonymous run would be the silent account
 * switch the whole feature exists to prevent.
 */
function credentialsUnavailableVerdict(url: string, reason: string): UrlSupportResult {
  return { url, state: 'INDETERMINATE', extractor: '', cached: false, reason };
}

/**
 * A2 (D-343) — the credential seam of the pre-check.
 *
 * Two calls, deliberately: `profileIdFor` is cheap (a profiles.json read) and
 * feeds the verdict cache key, so a cache hit costs no lease at all; `lease`
 * issues the short-lived working copy only when an engine run is really about
 * to happen. The implementation lives in `auth/auth-runtime.ts`.
 */
export interface SiteSupportAuthPort {
  profileIdFor(url: string): Promise<
    { readonly ok: true; readonly profileId: string | null } | { readonly ok: false }
  >;
  lease(
    url: string,
    profileId: string | null,
  ): Promise<{ readonly cookiesFile: string | null; release(): Promise<void> } | null>;
}

export class SiteSupportService {
  private readonly options: SiteSupportServiceOptions;
  private catalogSlot: CatalogSlot | null = null;
  /** One in-flight catalog fetch is shared; a second click must not spawn again. */
  private catalogInflight: { readonly generation: number; readonly promise: Promise<ExtractorCatalogResult> } | null = null;
  private readonly verdicts = new Map<string, VerdictSlot>();
  private readonly verdictInflight = new Map<
    string, { readonly generation: number; readonly promise: Promise<UrlSupportResult> }
  >();
  /**
   * Memoised engine version.
   *
   * `--version` is a real subprocess, so calling it on every cache lookup would
   * cost exactly what the cache exists to avoid. It is memoised for the catalog
   * TTL, which is the same window the cached list is trusted for; a self-update
   * clears it via `invalidate()`, and a successful `listExtractors()` refreshes
   * it for free from the catalog's own report.
   */
  private identitySlot: { value: string; atMs: number } | null = null;
  /**
   * D-369: bumped by `invalidate()`. Anything that started before the bump (an
   * in-flight `--version` probe, catalog listing or URL check) must not write
   * its old-engine answer back into the freshly cleared caches when it lands.
   */
  private generation = 0;

  constructor(options: SiteSupportServiceOptions) {
    this.options = options;
  }

  /** Is the running engine able to answer these questions at all? */
  get available(): boolean {
    return supportsSiteDiscovery(this.options.engine);
  }

  private capability(): SiteDiscovery | null {
    return supportsSiteDiscovery(this.options.engine) ? this.options.engine : null;
  }

  /**
   * The extractor catalog, from cache when the ENGINE IDENTITY still matches.
   *
   * `force` bypasses the TTL but NOT the identity check — the refresh button
   * asks "ask the engine again", it can never ask "keep the old answer".
   */
  async catalog(force = false): Promise<ExtractorCatalogResult> {
    const engine = this.capability();
    if (engine === null) {
      return {
        ok: false,
        reason: 'ENGINE_UNAVAILABLE',
        detail: 'this engine cannot list extractors',
      };
    }
    const enginePath = this.options.enginePath;

    if (!force && this.catalogSlot !== null) {
      const slot = this.catalogSlot;
      const version = await this.identity();
      // D-369: `identity()` awaits a subprocess; an engine update + invalidate()
      // can land in between and clear the slot. Re-check the same object.
      if (this.catalogSlot === slot) {
        const age = this.options.clock.nowEpochMs() - slot.fetchedAtMs;
        // R1-02: the slot was WRITTEN with the path the engine reported, so the
        // lookup must resolve the same way. Comparing the injected path against a
        // slot keyed on a different string made the cache miss 100% of the time
        // whenever those two differed — a fresh `--list-extractors` subprocess on
        // every panel open, while every unit test (same path on both sides) passed.
        const path = this.slotPath(slot, enginePath);
        if (slot.key === extractorCacheKey(path, version, this.plugins())
          && isCatalogFresh(slot.catalog, path, version, age,
            this.options.catalogTtlMs ?? EXTRACTOR_CACHE_TTL_MS, this.plugins())) {
          // R1-06: `cached` is reported HERE, where the hit actually happened,
          // instead of being inferred by the IPC layer from "did the caller ask
          // for a refresh".
          return { ok: true, catalog: slot.catalog, cached: true };
        }
      }
    }

    // D-370: an in-flight listing started under an older generation belongs to
    // the old engine and must not be handed to a request made after
    // invalidate(); only a same-generation request may join it.
    if (this.catalogInflight !== null && this.catalogInflight.generation === this.generation) {
      return this.catalogInflight.promise;
    }
    const generation = this.generation;
    const pending = (async (): Promise<ExtractorCatalogResult> => {
      const result = await engine.listExtractors();
      if (!result.ok) {
        // A failed-but-fresh fetch DROPS the previous catalog rather than
        // serving it: once we cannot re-confirm the list, presenting the old one
        // as current would be the stale-list failure the requirement forbids.
        //
        // D-370: only the CURRENT generation may drop the slot. A listing that
        // started before invalidate() and failed afterwards says nothing about
        // the new engine's valid cache, so it must not wipe it.
        if (generation === this.generation) this.catalogSlot = null;
        await this.options.logger?.warn('sites.catalog', 'listing failed', {
          reason: result.reason,
        });
        return result;
      }
      const catalog = result.catalog;
      if (generation !== this.generation) {
        // D-369: an engine update invalidated the cache while this listing was
        // running. Return the answer to the caller that asked, but never cache
        // the old-engine list under the new generation.
        return { ok: true, catalog, cached: false };
      }
      // Trust the engine's own reported path/version for the slot key, falling
      // back to the injected path when it did not report one. This keeps the
      // cache identity tied to WHAT RAN rather than to what we intended to run.
      const path = catalog.enginePath === '' ? enginePath : catalog.enginePath;
      this.identitySlot = { value: catalog.engineVersion, atMs: this.options.clock.nowEpochMs() };
      this.catalogSlot = {
        key: extractorCacheKey(path, catalog.engineVersion, this.plugins()),
        catalog,
        fetchedAtMs: this.options.clock.nowEpochMs(),
      };
      return { ok: true, catalog, cached: false };
    })();
    const entry = { generation, promise: pending };
    this.catalogInflight = entry;
    // D-370: clear only our own entry. An invalidate() + new catalog() may
    // already have installed a newer in-flight fetch while this one resolved.
    const release = (): void => { if (this.catalogInflight === entry) this.catalogInflight = null; };
    void pending.then(release, release);
    return pending;
  }

  /** The plugin component of the identity; see `pluginSignature` above. */
  private plugins(): string {
    return this.options.pluginSignature ?? DEFAULT_PLUGIN_SIGNATURE;
  }

  /**
   * The path component to COMPARE with — the exact expression the slot key was
   * built from. Split out so "write" and "read" can never drift apart again.
   */
  private slotPath(slot: CatalogSlot, fallback: string): string {
    const reported = slot.catalog.enginePath ?? '';
    return reported === '' ? fallback : reported;
  }

  /**
   * §3.3/§3.4 — pre-check ONE url, with the caches.
   *
   * T5: `signal` is the user's cancellation for THIS call. It is forwarded to
   * the engine (which kills the child and answers CANCELLED) and it disables
   * in-flight sharing — a shared promise could not be killed on one caller's
   * behalf without killing somebody else's check too.
   *
   * `previousState` is NOT accepted from the caller: a cached verdict is only
   * ever produced here, so no caller can assert "this was already checked".
   */
  async check(url: string, force = false, signal?: SpawnAbortSignal): Promise<UrlSupportResult> {
    return this.checkUrl(url, force, signal);
  }

  /**
   * The same call under its descriptive name. Both exist because the IPC port
   * (`SiteSupportPortLike`) and the pre-check gate (`PrecheckPortLike`) each
   * name the operation the way their reader expects — one adapter satisfies
   * both, and no caller has to remember which spelling belongs where.
   */
  async checkUrl(
    url: string,
    force = false,
    signal?: SpawnAbortSignal,
  ): Promise<UrlSupportResult> {
    // T5: read through a lambda — the flag can flip while we await, and a fresh
    // call per check never inherits a stale narrowing across an await.
    const signalAborted = (): boolean => signal?.aborted === true;
    // T5: a caller that already cancelled gets the CANCELLED state without
    // touching the caches — "stop" must never be answered from memory.
    if (signalAborted()) return cancelledVerdict(url);
    const generation = this.generation;
    const engine = this.capability();
    if (engine === null) {
      return {
        url, state: 'INDETERMINATE', extractor: '', cached: false,
        reason: 'pre-check unavailable in this build',
      };
    }
    const version = await this.identity();
    const network = this.options.network?.() ?? {};
    // A2 (D-343): a verdict is a statement about what this engine can do with
    // this URL UNDER THIS ACCOUNT. The profile id — never a cookie value and
    // never the per-operation lease path — joins the key, so switching accounts
    // cannot serve the previous account's answer.
    const auth = this.options.auth;
    let profileId: string | null = null;
    if (auth !== undefined) {
      const resolved = await auth.profileIdFor(url);
      if (!resolved.ok) return credentialsUnavailableVerdict(url, 'credential store unavailable');
      profileId = resolved.profileId;
    }
    const key = supportCacheKey(
      url, this.options.enginePath, version, this.plugins(),
      networkContextSignature({
        ...network,
        ...(profileId === null ? {} : { authProfileId: profileId }),
      }),
    );

    if (!force) {
      const hit = this.verdicts.get(key);
      if (hit !== undefined
        && this.options.clock.nowEpochMs() - hit.atMs < (this.options.verdictTtlMs ?? DEFAULT_VERDICT_TTL_MS)) {
        return { ...hit.result, cached: true };
      }
    }

    // T5: an abortable call never SHARES an in-flight check. Sharing would mean
    // one caller's abort kills (or poisons) a concurrent caller's check, which
    // is a worse failure than one duplicate engine spawn for the same URL.
    if (signal === undefined) {
      const pending = this.verdictInflight.get(key);
      if (pending !== undefined && pending.generation === generation) return pending.promise;
    }

    // A2: only now — an engine run is really about to happen — is a short-lived
    // working copy issued. It is per-URL and released when the check settles, so
    // the three pre-check workers never share one writable cookie file.
    let leased: { cookiesFile: string | null; release(): Promise<void> } | null = null;
    if (auth !== undefined) {
      leased = await auth.lease(url, profileId);
      if (leased === null) {
        return credentialsUnavailableVerdict(url, 'credentials unavailable for this url');
      }
    }

    const opts: UrlSupportCheckOptions = {
      jsRuntimePath: this.options.jsRuntimePath,
      timeoutMs: URL_PRECHECK_TIMEOUT_MS,
      ...(network.proxy === undefined ? {} : { proxy: network.proxy }),
      ...(network.userAgent === undefined ? {} : { userAgent: network.userAgent }),
      // With the auth port present it OWNS the cookie file: a matched profile
      // must never run next to the legacy path, and an unusable legacy file
      // must never degrade into an anonymous check.
      ...(auth === undefined
        ? (network.cookiesFile === undefined ? {} : { cookiesFile: network.cookiesFile })
        : (leased !== null && leased.cookiesFile !== null
          ? { cookiesFile: leased.cookiesFile }
          : {})),
      ...(signal === undefined ? {} : { signal }),
    };
    const task = engine.checkUrlSupport(url, opts)
      .then((result) => {
        // §3.7: only a SETTLED answer is remembered. INDETERMINATE / TIMEOUT /
        // CANCELLED are re-asked next time, so one flaky moment cannot condemn
        // a URL for the rest of the session.
        //
        // An UNKNOWN engine version also disables caching: we cannot name the
        // engine that produced the verdict, so we cannot tell later whether it
        // still applies.
        if (generation === this.generation && isCacheableSupport(result.state) && version !== '') {
          this.rememberVerdict(key, result);
        }
        return result;
      })
      .catch(async (error: unknown) => {
        // `checkUrlSupport` is documented never to throw. If an adapter still
        // does, that is OUR bug to report — and the user must not be blocked,
        // so the url stays INDETERMINATE. T5: unless the caller cancelled — a
        // cancelled check is CANCELLED, not "the site could not be classified".
        if (signalAborted()) return cancelledVerdict(url);
        await this.options.logger?.error('sites.precheck', 'pre-check threw', {
          message: error instanceof Error ? error.message : String(error),
        });
        return {
          url, state: 'INDETERMINATE' as UrlSupportState, extractor: '', cached: false,
          reason: 'pre-check failed unexpectedly',
        };
      })
      .finally(() => {
        // A2: the short-lived lease dies with the check, whatever its outcome.
        if (leased !== null) void leased.release().catch(() => undefined);
      });
    if (signal === undefined) {
      const entryKey = key;
      const release = (): void => {
        // D-370: only delete our own entry — a later generation may have
        // superseded it under the same key.
        if (this.verdictInflight.get(entryKey)?.promise === task) this.verdictInflight.delete(entryKey);
      };
      void task.then(release, release);
      // D-378: invalidate() may have landed while identity() / lease() were in
      // flight. This task captured an older generation, so registering it now
      // would overwrite a new-generation in-flight slot under the same key (the
      // next caller would miss the dedupe and spawn a duplicate engine check).
      if (generation === this.generation) {
        this.verdictInflight.set(key, { generation, promise: task });
      }
    }
    return task;
  }

  /** Drop every cached verdict. Used when network settings change. */
  forgetVerdicts(): void {
    this.verdicts.clear();
  }

  /** Drop everything, including the identity: call after an engine self-update. */
  invalidate(): void {
    // D-369: bump FIRST so in-flight probes/listings/checks that started against
    // the old engine cannot repopulate the cleared caches when they resolve.
    this.generation += 1;
    this.catalogSlot = null;
    this.catalogInflight = null;
    this.identitySlot = null;
    this.verdicts.clear();
    this.verdictInflight.clear();
  }

  /** Memoised `--version` of the live engine; `''` means "cannot be read". */
  private async identity(): Promise<string> {
    const ttl = this.options.catalogTtlMs ?? EXTRACTOR_CACHE_TTL_MS;
    const now = this.options.clock.nowEpochMs();
    if (this.identitySlot !== null && now - this.identitySlot.atMs < ttl) {
      return this.identitySlot.value;
    }
    const generation = this.generation;
    let value = '';
    try {
      const raw = await this.options.engineVersion?.();
      value = typeof raw === 'string' ? raw.trim() : '';
    } catch {
      // An unreadable version must NOT silently match a cached entry; `''`
      // makes `isCatalogFresh` treat the slot as stale and disables verdict
      // caching entirely.
      value = '';
    }
    // D-369: an invalidate() that landed while `--version` was in flight wins;
    // never write the pre-update version back into the cleared slot.
    if (generation === this.generation) {
      // D-380: stamp the clock when the probe FINISHED, not when it started —
      // a slow `--version` must not eat into the TTL it is about to earn.
      this.identitySlot = { value, atMs: this.options.clock.nowEpochMs() };
    }
    return value;
  }

  private rememberVerdict(key: string, result: UrlSupportResult): void {
    const max = Math.max(1, this.options.maxVerdicts ?? DEFAULT_MAX_VERDICTS);
    if (this.verdicts.size >= max) {
      // Map preserves insertion order; dropping the oldest keeps the cache
      // bounded without a clock dependency (and without an LRU library).
      const oldest = this.verdicts.keys().next();
      if (!oldest.done) this.verdicts.delete(oldest.value);
    }
    this.verdicts.set(key, { key, result, atMs: this.options.clock.nowEpochMs() });
  }
}
