import type { ComponentType } from 'react';
import { Platform } from 'react-native';
import NativeBugsee from './NativeBugsee';
import { PACKAGE_VERSION } from './version';
import { wrap } from './viewtree/anchor';
import { collectWrapperFacts } from './wrapper/collect';
import { wrapperIdentity } from './wrapper/identity';
import { setOwnerRectangles } from './secure/registry';
// For its effect, eagerly (Metro's inlineRequires defers only what is read): follows native Animated events
// from here on, so those attached before the first <BugseeSecure> mounts are counted too.
import './secure/followEvents';
import type { SecureRectangle } from './secure/rectangles';
import { Status } from './status';
import { statusForEvent } from './wrapper/events';
import type { LifecycleEvent } from './wrapper/events';
import { setReportHandler as installReportHandler } from './report/dispatcher';
import { createReport as openCreatedReport } from './report/CreatedReport';
import type { BugseeCreatedReport, BugseeReportHandler } from './report/types';
import { log as sendLog } from './logs/log';
import { installConsoleCapture } from './console/capture';
import { setLogFilter as installLogFilter } from './logs/filter';
import type { LogFilter } from './logs/filter';
import { addBreadcrumb as recordBreadcrumb } from './breadcrumbs/add';
import {
  setBreadcrumbFilter as installBreadcrumbFilter,
  setBreadcrumbUrlScrubber as installBreadcrumbUrlScrubber,
} from './breadcrumbs/filter';
import type { BreadcrumbUrlScrubber } from './breadcrumbs/url-scrub';
import type { Breadcrumb, BreadcrumbFilter } from './breadcrumbs/types';
import { setNetworkFilter as installNetworkFilter } from './network/filter';
import type { NetworkFilter } from './network/filter';
import { addNetworkEvent as recordNetworkEvent } from './network/add';
import type { AddedNetworkEvent } from './network/add';
import { type IssueSeverity, LogLevel } from './options/enums';
import { BugseeLaunchOptions } from './options/BugseeLaunchOptions';
import { warnUnknownOptions } from './options/unknownKeys';
import { labelsArgument, severityArgument } from './report/fields';
import {
  assertEventOrTraceName,
  assertTraceValue,
  copyEventParams,
} from './data/validate';
import type { EventParams, TraceValue } from './data/validate';
import { encodeBridgeObject } from './bridge/json';
import { AttributeErrorCode, BugseeAttributeError } from './attributes/errors';
import {
  assertIdentifierString,
  normalizeAttributeReadValue,
  normalizeAttributesMap,
  normalizeIdentifier,
  validateAttributeName,
  validateAttributeValue,
} from './attributes/validate';
import type { AttributeReadValue, AttributeValue } from './attributes/validate';
import { encodeExceptionOptions, encodeReportOptions } from './exceptions/options';
import type { ExceptionOptions, ReportOptions } from './exceptions/options';
import {
  installExceptionHandlers,
  setCrashDetectionOptedOut,
  setExceptionCaptureEnabled,
} from './exceptions/handlers';
import {
  markReported,
  reportHandled,
  reportUnhandled,
} from './exceptions/report';
import { notify as queueNotification } from './apm/notify';
import {
  getActiveSpan as readActiveSpan,
  startSpan as openSpan,
  startTransaction as openTransaction,
} from './apm/span';
import type { BugseeSpan, BugseeTransaction } from './apm/span';
import type { SpanAttribute } from './apm/types';
import { appearance as reportAppearance } from './appearance/report';
import type { ReportAppearance } from './appearance/report';

const DETECT_CRASH_OPTION = 'com.bugsee.option.detect.crash';

function applyExceptionCaptureFromOptions(options: LaunchOptions): void {
  const enabled = options[DETECT_CRASH_OPTION] !== false;
  setExceptionCaptureEnabled(enabled);
  setCrashDetectionOptedOut(!enabled);
}

export { Status } from './status';

const KNOWN_STATUSES: ReadonlySet<number> = new Set(Object.values(Status));

const KNOWN_ATTRIBUTE_ERROR_CODES: ReadonlySet<string> = new Set(
  Object.values(AttributeErrorCode),
);

/**
 * Translates a native rejection into a `BugseeAttributeError` carrying the
 * same `.code`, so a caller can match on `.code` no matter which side raised
 * it. Anything else -- including a `BugseeAttributeError` already (JS
 * validation raises those directly) -- passes through unchanged.
 */
function toAttributeError(error: unknown): unknown {
  if (error instanceof BugseeAttributeError) {
    return error;
  }
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (typeof code === 'string' && KNOWN_ATTRIBUTE_ERROR_CODES.has(code)) {
    const message = (error as { message?: unknown }).message;
    return new BugseeAttributeError(
      code as AttributeErrorCode,
      typeof message === 'string' ? message : code,
    );
  }
  return error;
}

export type LaunchOptions = Record<string, unknown>;

/**
 * What `launch` and `relaunch` take: the options object (`createDefaultLaunchOptions()` and its
 * accessors), or the plain `com.bugsee.option.*` map it serialises to. Both are the same payload.
 */
export type LaunchOptionsInput = BugseeLaunchOptions | LaunchOptions;

/**
 * The native payload for either form. An options object is serialised here, once, so callers never have to.
 *
 * Also warns about keys the running platform's SDK would silently drop. Both SDKs ignore an unknown key
 * without any error, so a misspelt or 6.x-style name (`ShakeToReport`) otherwise leaves the setting
 * unapplied with nothing to say so. The launch itself is unchanged.
 */
function nativeOptionsOf(options: LaunchOptionsInput): LaunchOptions {
  const native =
    options instanceof BugseeLaunchOptions
      ? BugseeLaunchOptions.serialize(options)
      : options;
  if (Platform.OS === 'ios' || Platform.OS === 'android') {
    warnUnknownOptions(Platform.OS, native);
  }
  return native;
}

class Bugsee {
  /**
   * Starts the SDK. `options` is the options object from `createDefaultLaunchOptions()` as is, or
   * the plain option map; there is no serialise step to call. Resolves to whether the native side
   * launched. It can decline (token rejected) without that being an error the caller should
   * throw on. When the SDK is already running it resolves `true` and new native SDK options are ignored.
   *
   * Installs the global JS exception handlers (ErrorUtils and unhandled
   * promise rejections). On Hermes, the last caller of
   * `enablePromiseRejectionTracker` wins — Hermes has no getter — so another
   * SDK that installs a tracker after this call replaces ours.
   *
   * After the native call resolves, patches `console.*` so each line still
   * prints and is then forwarded through the wrapper channel. A rejection
   * does not install the patch. A later call does not wrap the functions
   * again; it does re-read `com.bugsee.option.capture.logs`.
   */
  async launch(token: string, options: LaunchOptionsInput = {}): Promise<boolean> {
    assertUsableToken(token);
    const nativeOptions = nativeOptionsOf(options);
    // Registered before launching, not after: the SDK reads the wrapper while
    // composing a report's environment, and a crash during start-up would
    // otherwise produce a report that does not say what wrapper it came from.
    this.registerWrapper();
    installExceptionHandlers();
    applyExceptionCaptureFromOptions(nativeOptions);
    const launched = await NativeBugsee.launch(token, nativeOptions);
    installConsoleCapture(nativeOptions);
    return launched;
  }

  /**
   * Tells the SDK what wrapper it is running under.
   *
   * Idempotent and cheap, so `launch`, `relaunch` and `attach` can all call it; the
   * SDK replaces whatever was registered.
   */
  private registerWrapper(): void {
    NativeBugsee.setWrapperInfo(
      wrapperIdentity(collectWrapperFacts(PACKAGE_VERSION)),
    );
  }

  /**
   * Restarts an already-launched session.
   *
   * With **no argument** it keeps the options the app supplied: it replays
   * {@link getHostLaunchOptions}, the SDK's own record of them, so a plain
   * `relaunch()` does not reset every setting. (The native SDKs' bare relaunch
   * restarts with defaults.) With an argument, including `{}`, it restarts with
   * exactly those options: whatever you leave out returns to the SDK default.
   *
   * Installs the console patch after the native call resolves, same as
   * {@link launch}. A second install does not wrap again.
   */
  async relaunch(options?: LaunchOptionsInput): Promise<boolean> {
    const nativeOptions = nativeOptionsOf(
      options === undefined ? await this.getHostLaunchOptions() : options,
    );
    this.registerWrapper();
    installExceptionHandlers();
    applyExceptionCaptureFromOptions(nativeOptions);
    const relaunched = await NativeBugsee.relaunch(nativeOptions);
    installConsoleCapture(nativeOptions);
    return relaunched;
  }

  /**
   * Publishes the regions the SDK must not record on `display`, replacing
   * whatever this method published for it before. An empty list clears them.
   *
   * Regions held by a mounted `<BugseeSecure>` are kept apart and published
   * alongside: clearing here never uncovers a component, and a component
   * unmounting never clears these.
   *
   * Synchronous by design. The SDK PULLS these 2-3 times a second from its own
   * thread and never waits on JS, so there is nothing to await; a promise here
   * would only invite a caller to believe a region was redacted before it was.
   *
   * The whole call is rejected if any rectangle is malformed, rather than the
   * bad one being dropped: publishing the rest would leave the caller believing
   * the missing region is redacted when it is not.
   */
  setSecureRectangles(
    rectangles: readonly SecureRectangle[],
    display: number = 0,
  ): void {
    if (!Number.isInteger(display) || display < 0) {
      throw new RangeError(
        'display must be a non-negative integer; ' +
          'a fractional index reaches the native cast and silently addresses display 0',
      );
    }
    setOwnerRectangles(`manual:${display}`, display, rectangles);
  }

  /**
   * Suppresses everything that describes the screen: the video (black
   * frames), the report screenshot (black), touch/gesture recording and the
   * view hierarchy. Logs, network events, custom events and traces keep
   * recording throughout (design doc §4.1).
   *
   * Both platforms honour it before `launch()`: blackout then holds from the
   * first captured frame (Android 7.4.0 applies it at launch,
   * bugsee-android#248). Call it before `launch()` to keep the first seconds
   * of a session redacted.
   *
   * {@link isBlackout} verifies whether it actually took effect.
   */
  startBlackout(): void {
    NativeBugsee.startBlackout();
  }

  /** Resumes everything {@link startBlackout} suppressed. */
  endBlackout(): void {
    NativeBugsee.endBlackout();
  }

  /** The current blackout state, as {@link startBlackout} / {@link endBlackout} left it. */
  async isBlackout(): Promise<boolean> {
    return NativeBugsee.isBlackout();
  }

  /** Captures the view hierarchy immediately, outside a normal snapshot pass. */
  captureViewHierarchy(): void {
    NativeBugsee.captureViewHierarchy();
  }

  /**
   * Wraps the app's root component so the SDK can capture the on-screen view
   * hierarchy ("vh") -- the anonymised tree of what is on screen that
   * annotates a bug report or a live capture. Without this, the SDK's view-
   * hierarchy request always comes back empty: there is nothing registered
   * for it to walk.
   *
   * Renders `Root` unchanged, alongside an invisible anchor the view-tree
   * walk uses to find the app's fiber tree; neither is ever drawn on top of
   * the app or intercepts a touch. Usage:
   * `AppRegistry.registerComponent(appName, () => Bugsee.wrap(App))`.
   */
  wrap<P extends object>(Root: ComponentType<P>): ComponentType<P> {
    return wrap(Root);
  }

  /**
   * Subscribes to the SDK's lifecycle events.
   *
   * Events arrive OFF the main thread on both platforms and are delivered to
   * JavaScript as they come; nothing is queued while no subscriber exists, so
   * a subscription made after launch does not replay what it missed. Ask
   * `getStatus()` for the current state rather than reconstructing it.
   *
   * An event this version does not know is delivered unchanged rather than
   * dropped: a newer SDK must be able to reach a subscriber through an older
   * wrapper.
   */
  onLifecycleEvent(
    listener: (event: LifecycleEvent) => void,
  ): { remove: () => void } {
    return NativeBugsee.onLifecycleEvent(listener);
  }

  /**
   * Subscribes to the SDK's status transitions.
   *
   * Derived from the lifecycle channel, not a second native one: Android has
   * no status listener at all and iOS's belongs to the app's own delegate.
   * Only the four transition events produce a call; everything else is
   * silent, because reporting a status for a non-transition would say the SDK
   * had moved when it had not.
   */
  onStatusChange(
    listener: (status: Status) => void,
  ): { remove: () => void } {
    return NativeBugsee.onLifecycleEvent((event: LifecycleEvent) => {
      const status = statusForEvent(event);
      if (status !== undefined) {
        listener(status);
      }
    });
  }

  /**
   * Stops the current session. A blackout in force ends with it, on both
   * platforms: it lasts until {@link endBlackout} or `stop()`. A
   * {@link startBlackout} made before `launch()` is held until launch, and
   * `stop()` on an SDK that was never launched does not cancel it. What
   * `relaunch()` does to a blackout is platform-defined and unspecified.
   */
  async stop(): Promise<boolean> {
    return NativeBugsee.stop();
  }

  /**
   * Installs the handler the SDK hands a report to before and/or after it
   * builds one. See `BugseeReportHandler` for the full phase contract.
   *
   * Register before `launch()` to see reports the SDK recovers at launch --
   * a handler installed afterward misses whatever launch already recovered.
   * `null` tells the SDK no phase is wanted; a later call can resume
   * delivery.
   *
   * `onBeforeReportCreated` is at-most-once and may be skipped for a given
   * report; `onAfterReportCreated` is at-least-once and MUST be idempotent
   * (`setLabels`/`setAttribute`, not appending; check `getAttachmentNames()`
   * before adding one).
   *
   * **Attachments.** A report holds at most 5 attachments of at most 3 MB each on both
   * platforms (Android 7.7.0, iOS 7.2.0; it was 1000). An attachment past either limit is
   * dropped and the SDK logs it. A file is captured when it is added, and `move` is honoured.
   * `onAfterReportCreated` must check `getAttachmentNames()` before adding.
   *
   * A mutation made after the callback settles, or after
   * its handle's deadline passes -- the SDK's deadline, not one the app
   * negotiates -- does not reach the report.
   *
   * Budgets: 25 s per callback for a live report on both platforms (never
   * raised above that; on Android it follows a lower
   * `report-handler-callback-timeout`). A report recovered at launch gets
   * 2.5 s on iOS (off main, best-effort, edits land only until the bundle is
   * assembled). On Android, a Java uncaught-exception relaunch launched from
   * JS gets the live 25 s on `BugseeReportHandlerThread`. An NDK relaunch,
   * and Android's early bounded recovery, never reach JS. So async I/O in
   * `onAfterReportCreated` can succeed on a Java relaunch and silently miss
   * on iOS recovery or an Android NDK relaunch. Details on
   * `BugseeReportHandler`.
   */
  setReportHandler(handler: BugseeReportHandler | null): void {
    installReportHandler(handler);
  }

  /**
   * Creates and uploads a bug report immediately, without showing any UI.
   *
   * Does nothing before `launch()`. `showReportDialog` runs
   * `onBeforeReportCreated` before the dialog opens.
   *
   * `summary` and `description` must both be strings (an empty string is
   * fine; only the type is checked). Omitted `severity` crosses as `0`,
   * which is the SDK's default. Omitted `labels` cross as `null`.
   * `options.videoIncluded: false` leaves the captured video out of this
   * report (Android 7.7.0, iOS 7.2.0); a sixth argument throws `TypeError`.
   */
  upload(
    summary: string,
    description: string,
    severity?: IssueSeverity,
    labels?: readonly string[],
    options?: ReportOptions,
  ): void {
    if (arguments.length > 5) {
      throw new TypeError('Bugsee.upload takes at most five arguments');
    }
    if (typeof summary !== 'string') {
      throw new TypeError(
        `Bugsee.upload requires summary to be a string, got ${typeof summary}`,
      );
    }
    if (typeof description !== 'string') {
      throw new TypeError(
        `Bugsee.upload requires description to be a string, got ${typeof description}`,
      );
    }
    NativeBugsee.upload(
      summary,
      description,
      severityArgument(severity, 'upload'),
      labelsArgument(labels, 'upload'),
      encodeReportOptions(options),
    );
  }

  /**
   * Shows the bug-report dialog.
   *
   * Does nothing before `launch()`. The dialog runs `onBeforeReportCreated`
   * before it opens.
   *
   * `summary` and `description` are omitted or a string, and cross as `null`
   * when absent. Severity and labels follow `upload`: omitted severity is
   * the SDK default (`0`), omitted labels cross as `null`.
   */
  showReportDialog(
    summary?: string,
    description?: string,
    severity?: IssueSeverity,
    labels?: readonly string[],
  ): void {
    const summaryText = optionalReportText(summary, 'summary');
    const descriptionText = optionalReportText(description, 'description');
    NativeBugsee.showReportDialog(
      summaryText,
      descriptionText,
      severityArgument(severity, 'showReportDialog'),
      labelsArgument(labels, 'showReportDialog'),
    );
  }

  /**
   * A report to fill and upload. Resolves `null` when the SDK made none
   * (not launched).
   *
   * One outstanding created report at a time. A second `createReport()`
   * before that one is uploaded rejects with `E_REPORT_CREATE_BUSY`. iOS
   * beta3 keeps created-report attributes in file-scope globals, so a second
   * create wipes the first.
   *
   * Android runs `onBeforeReportCreated` inside `createReport` and
   * `onAfterReportCreated` at upload. iOS runs both at upload, after copying
   * the created report's fields, so a handler `setLabels` there replaces the
   * app's labels.
   *
   * iOS created-report attachments: at most 3, each at most 3 MiB. The bridge
   * rejects a further or larger one with `E_REPORT_ATTACHMENT_REJECTED`. iOS
   * ignores `mimeType`. Android's cap is 5 attachments of 3 MiB each (the SDK
   * declines a further one; the bridge rejects it the same way). The iOS wrapper
   * stops at 3 on purpose, below the SDK's 5-per-report limit.
   */
  async createReport(): Promise<BugseeCreatedReport | null> {
    return openCreatedReport();
  }

  /**
   * One line into the Bugsee log: the app's own, through the native
   * `Bugsee.log` (source Bugsee, no tag). Recorded with
   * `com.bugsee.option.capture.logs` false, which turns off only what is
   * captured automatically. The app's log filter ({@link setLogFilter}) runs
   * on it natively, once, only when `requiresFiltering` is `true`; by
   * default it does not, as in the native SDKs. Dropped before launch().
   */
  log(message: string, level: LogLevel = LogLevel.Info, requiresFiltering: boolean = false): void {
    sendLog(message, level, requiresFiltering);
  }

  /**
   * Registers the only network filter. A later call replaces it. No
   * callback, or `null`, clears it. The callback receives the event the SDK
   * is about to record and returns that event to keep it. Omitting a
   * writable key the callback received drops the event. `url` is always
   * required. `body`, `headers`, `errorDescription`, `errorShortMessage`,
   * `statusText`, `redirectedFromURL`, and `error` are required when that
   * key was present, including when its value was `null`. A `null` value
   * on a key that was present clears that field. A key the snapshot omitted
   * stays omitted: setting that key to `null` leaves it out of the reply.
   * `null` and `undefined` drop the event. The native SDK invokes the
   * filter; JS answers on a later turn, and a callback that throws,
   * rejects, or does not settle within 9 s drops the event.
   *
   * On Android this package runs the built-in sanitizer on each event
   * before the callback, when
   * `com.bugsee.option.capture.network.default-sanitizer` is on. On iOS the
   * callback replaces the built-in sanitizer, so raw events reach it and
   * what it does not remove is recorded. The built-in rules also differ by
   * platform.
   *
   * This filter sees network events only. It is not applied to URLs in HTTP
   * breadcrumbs (when breadcrumb capture is on) or `http.client` performance
   * spans (on by default), and path segments in the `http_url` attribute of
   * `detect.http-errors` reports (off by default) are not passed through it.
   * Clean breadcrumb URLs with {@link setBreadcrumbUrlScrubber}, redact the
   * rest of a breadcrumb with {@link setBreadcrumbFilter}, or turn the
   * capture off. See "Network privacy" in the package README.
   */
  setNetworkFilter(callback?: NetworkFilter | null): void {
    installNetworkFilter(callback);
  }

  /**
   * Records a network event the SDK did not capture: a stack it does not
   * auto-instrument.
   *
   * `url` and `method` must be strings. `stage` names the native stage;
   * `completed` is that stage's name here (the device test records it).
   * Omitted, the stage is `completed`. The bridge stamps the time. The
   * event is built with the SDK exchange factory and handed back with
   * filtering required, so an installed {@link setNetworkFilter} still sees
   * it. This method does not run that filter, and it does not patch
   * `fetch` or XHR.
   *
   * A non-object throws `TypeError`. When the SDK makes no event the call
   * returns and native logs `addNetworkEvent dropped: the SDK made no event`.
   */
  addNetworkEvent(event: AddedNetworkEvent): void {
    recordNetworkEvent(event);
  }

  /**
   * Registers the log filter. A later call replaces it. Called with no
   * callback, or with `null`, clears it.
   *
   * The callback receives the line and returns the line to keep, or a
   * replacement string. `null` or `undefined` drops the line. The native SDK
   * is what invokes the filter; the callback runs on a later turn, and this
   * method does not wait for it. A callback that throws, rejects, or does
   * not settle within 9 s drops the line, and a late answer is ignored (iOS:
   * the bridge drops at 9 s; Android: the bridge stops waiting at 9 s and the
   * SDK drops at 10 s). It is not passed through.
   */
  setLogFilter(callback?: LogFilter | null): void {
    installLogFilter(callback);
  }

  /**
   * Records a breadcrumb built by the SDK's exchange factory, which stamps
   * the time. `timestamp` is not a field of `crumb`. `level` is `debug`,
   * `info`, `warning`, `error`, or `fatal`. `data` omitted or `null` leaves
   * the crumb without data.
   *
   * Capture stays off until launch options set `captureBreadcrumbs: true`,
   * on Android and on iOS. While it is off, this records nothing and the
   * filter is not offered a crumb.
   */
  addBreadcrumb(crumb: Breadcrumb): void {
    recordBreadcrumb(crumb);
  }

  /**
   * Registers the breadcrumb filter. A later call replaces it. Called with
   * no callback, or with `null`, clears it.
   *
   * The callback receives the crumb. Returning the crumb, or another object,
   * keeps it. `null` or `undefined` drops it. A keep must include every
   * writable key the snapshot sent (`category`, `level`, `message`, `type`,
   * and `data` when that key was present). Dropping one, or setting it
   * `undefined`, drops the crumb. A key the snapshot omitted stays omitted.
   * `data: null` clears data. `timestamp` is read-only and is not sent back.
   *
   * The callback runs on a later turn. This method does not wait for it. A
   * callback that throws, rejects, or does not settle within 9 s drops the
   * crumb, and a late answer is ignored. On both platforms the bridge
   * supplies that deadline: neither SDK has one. The original is not passed
   * through. A crumb already passed to `addBreadcrumb` is still offered to
   * the callback that was installed for it when this is cleared, or replaced
   * with another function, on that same turn.
   *
   * Capture stays off until launch options set `captureBreadcrumbs: true`,
   * on Android and on iOS. While it is off, `addBreadcrumb` records nothing
   * and the filter is not offered a crumb.
   */
  setBreadcrumbFilter(callback?: BreadcrumbFilter | null): void {
    installBreadcrumbFilter(callback);
  }

  /**
   * Cleans the URL of HTTP breadcrumbs before {@link setBreadcrumbFilter}'s
   * callback sees the crumb. Off by default.
   *
   * `true` drops `user:password@`, the query string and the fragment and
   * keeps the scheme, host, port and path. A function is a custom scrubber:
   * it maps the URL to the URL to record, and a throw or a non-string result
   * drops the crumb. `false`, `null` or `undefined` turns it off.
   *
   * It applies to crumbs whose `type` is `http` and whose `data.url` is a
   * string: the SDK's own HTTP crumbs (when `captureBreadcrumbs` is on) and
   * an `http` crumb passed to {@link addBreadcrumb}. This is the only way to
   * clean those URLs in the wrapper: {@link setNetworkFilter} does not see
   * them. It does not cover `http.client` performance spans or the
   * `http_url` attribute of `detect.http-errors` reports.
   *
   * Cost: with it off, nothing changes. With it on, native asks JS about
   * every breadcrumb (not only `http`), the same round trip an installed
   * breadcrumb filter costs, with the same 9 s deadline and fail-closed
   * rules. Call it on every launch of the JS runtime, as
   * {@link setBreadcrumbFilter}: after a reload, native drops crumbs until it
   * is called again. See "Network privacy" in the package README.
   */
  setBreadcrumbUrlScrubber(scrubber?: boolean | BreadcrumbUrlScrubber | null): void {
    installBreadcrumbUrlScrubber(scrubber);
  }

  /**
   * Records a named event, with optional params.
   *
   * `params` must be a plain object or omitted entirely -- `null` throws
   * `TypeError`, a change from 6.x, which accepted `null` there as "no
   * params". Pass no second argument (or `undefined`) instead.
   *
   * `params` is validated against the accepted value domain
   * (`src/data/validate.ts`) and copied before it crosses -- a value outside
   * that domain throws synchronously, in JS, rather than reaching native in
   * some guessed-at shape. It crosses as JSON text (`src/bridge/json.ts`), so
   * a `null` member arrives as `null` on both platforms. Omitting `params`
   * sends `null` natively, not `'{}'`: the bundle's event entry has no
   * `params` key at all when none were given.
   */
  event(name: string, params?: EventParams): void {
    assertEventOrTraceName('event', name);
    if (params === undefined) {
      NativeBugsee.event(name, null);
      return;
    }
    NativeBugsee.event(name, encodeBridgeObject(copyEventParams(params)));
  }

  /**
   * Records a named trace value.
   *
   * Dispatches on `typeof value` to one of three typed native methods --
   * `traceNumber`, `traceString` or `traceBoolean` -- rather than one
   * untyped call: codegen has no union parameter type, and an untyped path
   * would let a boolean silently arrive as `0`/`1` on the SDK side. `value`
   * is validated first, so nothing outside the domain reaches any of them.
   */
  trace(name: string, value: TraceValue): void {
    assertEventOrTraceName('trace', name);
    assertTraceValue(value);
    if (typeof value === 'number') {
      NativeBugsee.traceNumber(name, value);
    } else if (typeof value === 'string') {
      NativeBugsee.traceString(name, value);
    } else {
      NativeBugsee.traceBoolean(name, value);
    }
  }

  /**
   * Runs `fn`, translating any rejection into a `BugseeAttributeError`.
   * `fn` validates its own arguments FIRST, synchronously, inside this same
   * async function body -- a synchronous throw there becomes this promise's
   * rejection automatically, so a validation failure never crosses the
   * bridge and never throws synchronously either.
   */
  private async runAttributeOp<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw toAttributeError(error);
    }
  }

  /**
   * Sets an attribute, dispatching on `typeof value` to one of three typed
   * native methods -- exactly as {@link trace} does, and for the same
   * reason: there is no untyped bridge parameter a boolean could not
   * silently become `0`/`1` through.
   *
   * Persists across launches. Android stores a fractional or large number as
   * a 32-bit float, so `setAttribute('k', 0.1)` can read back as
   * `0.10000000149011612` -- the value the report itself carries, not a
   * rounding bug in this wrapper. iOS drops a value whose archived size
   * exceeds about 1.1 KB. In practice a string of up to ~800 ASCII
   * characters is safe on both platforms; Android accepts up to 1024 UTF-16
   * units. A string longer than that can be rejected here with
   * `E_ATTRIBUTE_REJECTED` on iOS while the same value is kept on Android.
   */
  async setAttribute(name: string, value: AttributeValue): Promise<void> {
    return this.runAttributeOp(async () => {
      const validName = validateAttributeName(name);
      const validValue = validateAttributeValue(value);
      if (typeof validValue === 'string') {
        await NativeBugsee.setAttributeString(validName, validValue);
      } else if (typeof validValue === 'number') {
        await NativeBugsee.setAttributeNumber(validName, validValue);
      } else {
        await NativeBugsee.setAttributeBoolean(validName, validValue);
      }
    });
  }

  /** One attribute's current value, or `undefined` when it is not set. */
  async getAttribute(name: string): Promise<AttributeReadValue | undefined> {
    return this.runAttributeOp(async () => {
      const validName = validateAttributeName(name);
      const raw = (await NativeBugsee.getAttribute(validName)) as { value?: unknown };
      return normalizeAttributeReadValue(raw?.value);
    });
  }

  /** Every attribute currently set, as the retained report will carry them. */
  async getAllAttributes(): Promise<Record<string, AttributeReadValue>> {
    return this.runAttributeOp(async () => normalizeAttributesMap(await NativeBugsee.getAllAttributes()));
  }

  /** Removes one attribute. A no-op if it was not set. */
  async clearAttribute(name: string): Promise<void> {
    return this.runAttributeOp(async () => {
      const validName = validateAttributeName(name);
      await NativeBugsee.clearAttribute(validName);
    });
  }

  /** Removes every attribute. */
  async clearAllAttributes(): Promise<void> {
    return this.runAttributeOp(() => NativeBugsee.clearAllAttributes());
  }

  /**
   * Sets the user identifier. Synchronous, unlike the attribute methods: no
   * size limit applies to it, so there is nothing a native read-back could
   * usefully reject.
   *
   * `''` clears instead of setting an empty identifier -- both SDKs treat an
   * empty identifier as "no identifier" on read, but only iOS treats SETTING
   * one as a clear; this makes the two consistent.
   */
  setUserIdentifier(identifier: string): void {
    assertIdentifierString(identifier);
    if (identifier.length === 0) {
      NativeBugsee.clearUserIdentifier();
      return;
    }
    NativeBugsee.setUserIdentifier(identifier);
  }

  /** The current user identifier, or `undefined` when none is set. */
  async getUserIdentifier(): Promise<string | undefined> {
    const raw = (await NativeBugsee.getUserIdentifier()) as { value?: unknown };
    return normalizeIdentifier(raw?.value);
  }

  /** Clears the user identifier. */
  clearUserIdentifier(): void {
    NativeBugsee.clearUserIdentifier();
  }

  /**
   * Wires up the JS layer when the native SDK launched itself — on Android,
   * from `com.bugsee.app-token` manifest metadata. Deliberately makes no
   * native launch call; doing so would start a second session.
   *
   * Registers the full wrapper identity first, as `launch` and `relaunch`
   * do: the native side registered only the type and version at process
   * start, so without this every report of an auto-launched session lacks
   * the context (React Native version, JS engine, dev build).
   *
   * Reads `com.bugsee.option.detect.crash` from the native launch options and
   * applies it before the global handlers are installed (R7). Capture is held
   * off during that read: the default is on, and the read yields, so a render
   * error in the gap would otherwise be reported when the option is false.
   * If the read rejects, capture stays off and the handlers are not installed.
   * The console patch is installed from those same options, after the
   * handlers; a rejected read does not install it either.
   */
  async attach(): Promise<void> {
    this.registerWrapper();
    setExceptionCaptureEnabled(false);
    const options = await this.getLaunchOptions();
    applyExceptionCaptureFromOptions(options);
    installExceptionHandlers();
    installConsoleCapture(options);
  }

  /**
   * The SDK's current status. An unrecognised native value reports as
   * `Stopped` rather than being passed through, so a newer native SDK adding
   * a state cannot leak a number no JS caller can interpret.
   */
  async getStatus(): Promise<Status> {
    const raw = await NativeBugsee.getStatus();
    return KNOWN_STATUSES.has(raw) ? (raw as Status) : Status.Stopped;
  }

  /** The options the SDK reports as being in effect. */
  async getLaunchOptions(): Promise<Record<string, unknown>> {
    return (await NativeBugsee.getLaunchOptions()) as Record<string, unknown>;
  }

  /**
   * Only the options the app supplied to `launch`/`relaunch`, without the SDK's
   * defaults that {@link getLaunchOptions} merges them over. Never contains a key
   * the SDK did not accept. This is what `relaunch()` with no argument replays.
   */
  async getHostLaunchOptions(): Promise<Record<string, unknown>> {
    return (await NativeBugsee.getHostLaunchOptions()) as Record<string, unknown>;
  }

  /**
   * Android: forgets the stored fullscreen-capture (MediaProjection) consent, so the
   * user is asked again at the next fullscreen capture. No-op on iOS.
   */
  resetVideoCapturePermission(): void {
    NativeBugsee.resetVideoCapturePermission();
  }

  /**
   * Android: hides every window of the activity with this fully qualified class name
   * (for example `com.example.MainActivity`) from video and screenshots. Works before
   * `launch()`. No-op on iOS; use `<BugseeSecure>` or `setSecureRectangles` there.
   */
  addSecureActivity(className: string): void {
    NativeBugsee.addSecureActivity(className);
  }

  /** Android: undoes {@link addSecureActivity}. No-op on iOS. */
  removeSecureActivity(className: string): void {
    NativeBugsee.removeSecureActivity(className);
  }

  /** Android: whether the activity is secure. Always `false` on iOS. */
  async isSecureActivity(className: string): Promise<boolean> {
    return NativeBugsee.isSecureActivity(className);
  }

  /**
   * The SDK's own test crash: a Java `RuntimeException` on Android, an
   * `NSException` on iOS. For a real native (signal) crash, see the bare
   * example's native helper package.
   */
  testNativeCrash(): void {
    NativeBugsee.testCrash();
  }

  /** Throws in JS, to verify the JS exception handler is wired up. */
  testJsCrash(): never {
    throw new Error('Bugsee test JS crash');
  }

  /**
   * Reports `error` as a handled error. Before launch() the SDKs drop it.
   * Validates `options` first: a bad option throws synchronously and nothing
   * crosses.
   */
  logException(error: unknown, options?: ExceptionOptions): void {
    encodeExceptionOptions(options);
    if (!markReported(error)) {
      return;
    }
    const extras =
      error instanceof Error
        ? undefined
        : { fallbackStack: dropFirstStackFrame(new Error().stack) };
    reportHandled(error, options, extras);
  }

  /**
   * Reports `error` as a crash; resolves once the SDK has it (at most 1.5 s
   * on iOS, 5 s on Android). iOS surfaces it at the next launch.
   */
  logUnhandledException(error: unknown): Promise<void> {
    if (!markReported(error, 'unhandled')) {
      return Promise.resolve();
    }
    const extras =
      error instanceof Error
        ? undefined
        : { fallbackStack: dropFirstStackFrame(new Error().stack) };
    return reportUnhandled(error, extras);
  }

  /**
   * Queues a notification for the app's messaging integrations. This does
   * not create a bug report: no video, logs or events are attached. Both
   * SDKs persist it and upload it in a batch. `urgent` skip-ahead POSTs
   * this item without draining older ones; omitted, the call is not urgent.
   *
   * Omitted `severity` crosses as `0`, which both SDKs treat as unset.
   * Omitted `fields` cross as null. A call before `launch()` is ignored by
   * the SDK. An empty title is rejected here, because both SDKs would drop
   * it and only log. A sixth argument throws `TypeError`.
   */
  notify(
    title: string,
    body?: string | null,
    severity?: IssueSeverity,
    fields?: Readonly<Record<string, string>> | null,
    urgent?: boolean,
  ): void {
    if (arguments.length > 5) {
      throw new TypeError('Bugsee.notify takes at most five arguments');
    }
    queueNotification(title, body, severity, fields, urgent);
  }

  /**
   * Starts a performance transaction and returns it. The bridge retains the
   * native object until {@link BugseeSpan.finish} releases it, including any
   * child that finish cancelled.
   *
   * `name` and `operation` are the SDK's two required strings. Omitted
   * `attributes` is the two-argument overload. The transaction becomes the
   * active span on the thread the bridge calls from, so a later
   * {@link startSpan} is its child. Both SDKs return a no-op when
   * performance monitoring is off; `finish` still releases that handle.
   */
  startTransaction(
    name: string,
    operation: string,
    attributes?: Readonly<Record<string, SpanAttribute>>,
  ): BugseeTransaction {
    return openTransaction(name, operation, attributes);
  }

  /**
   * Starts a span as a child of the active span on the bridge's thread.
   * With no active transaction, or with performance monitoring off, the SDK
   * returns a no-op. `finish` releases the handle either way.
   */
  startSpan(operation: string, description?: string | null): BugseeSpan {
    return openSpan(operation, description);
  }

  /**
   * The active span on the bridge's thread, or null when there is none.
   * A span this process already holds is the same object.
   */
  getActiveSpan(): BugseeSpan | null {
    return readActiveSpan();
  }

  /**
   * Report UI colors. One camelCase surface: Android applies
   * `setColor(ReportAppearance.X, int)`, iOS sets the matching property on
   * `BugseeTheme`. Setting a name that exists on only one platform throws on
   * the other. Reading a color this platform does not have returns
   * `undefined`. Reading a color it does have returns what the SDK stored.
   */
  get appearance(): ReportAppearance {
    return reportAppearance;
  }

  /**
   * Deletes collected data stored on the device. The SDK must be stopped
   * first: while launched, both platforms refuse (by design) and this
   * resolves `false`. The promise resolves with the SDK's own outcome, however
   * long the deletion takes. On iOS, if the SDK reports nothing for 60 s (with either
   * flag value), it rejects with code `E_DELETE_TIMEOUT`:
   * the outcome is unknown and the deletion may still finish.
   *
   * - `includingIntermediate`: `false` deletes the rolling capture data and
   *   keeps finished reports; `true` also deletes the data set aside for
   *   reports not yet bundled (report snapshots on both platforms; on Android
   *   also exported reports).
   * - `includingFinishedReports` (default `false`): also deletes the finished
   *   reports waiting for upload, which are otherwise still uploaded after
   *   the data is deleted (use it when a user withdraws consent).
   *
   * Platform difference with `includingFinishedReports: true`: iOS calls the
   * SDK's delete-everything form, which also deletes crashes not yet reported
   * and the learned performance baselines, and cancels pending uploads
   * (`includingIntermediate` is then moot). Android's 3-argument SDK method
   * deletes the finished report bundles only; it does not touch crashes not
   * yet reported. TODO: possible SDK follow-up to align the two.
   */
  deleteCollectedDataOnDevice(
    includingIntermediate: boolean,
    includingFinishedReports: boolean = false,
  ): Promise<boolean> {
    return NativeBugsee.deleteCollectedDataOnDevice(
      includingIntermediate,
      includingFinishedReports,
    );
  }
}

/**
 * `stack` with its first frame line removed, so a non-Error logged through the
 * facade has frames that start at the caller rather than at `logException`.
 */
function dropFirstStackFrame(stack: string | undefined): string | undefined {
  if (typeof stack !== 'string' || stack.length === 0) {
    return stack;
  }
  const lines = stack.split('\n');
  let firstFrame = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trimStart();
    if (
      trimmed.startsWith('at ') ||
      trimmed.startsWith('@') ||
      /^[^\s@]+@/.test(trimmed)
    ) {
      firstFrame = i;
      break;
    }
  }
  if (firstFrame === -1) {
    return stack;
  }
  lines.splice(firstFrame, 1);
  return lines.join('\n');
}

function optionalReportText(
  value: unknown,
  name: 'summary' | 'description',
): string | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new TypeError(
      `Bugsee.showReportDialog requires ${name} to be a string, got ${typeof value}`,
    );
  }
  return value;
}

/**
 * Rejects a blank or non-string token before the bridge, with the code and
 * message the native modules use for the same refusal (`E_TOKEN`), so a
 * caller matching on `.code` sees one answer whichever side raised it.
 */
function assertUsableToken(token: string): void {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw Object.assign(new Error('Bugsee.launch requires a non-empty app token'), {
      code: 'E_TOKEN',
    });
  }
}

export { WRAPPER_TYPE } from './wrapper/identity';
export { PACKAGE_VERSION } from './version';
export { BugseeLaunchOptions } from './options/BugseeLaunchOptions';
export { AndroidLaunchOptions } from './options/AndroidLaunchOptions';
export { IOSLaunchOptions } from './options/IOSLaunchOptions';
export { createDefaultLaunchOptions } from './options/createDefaultLaunchOptions';
export { endpointFor } from './options/endpoint';
export {
  CrashHandlerType,
  FrameRate,
  IssueSeverity,
  LogLevel,
  VideoMode,
  VideoQuality,
} from './options/enums';

export default new Bugsee();

export type { SecureRectangle } from './secure/rectangles';
export { BugseeSecure } from './secure/BugseeSecure';
export type { BugseeSecureProps } from './secure/BugseeSecure';

export type { LifecycleEvent } from './wrapper/events';

export { ReportErrorCode, BugseeReportError } from './report/errors';
export type {
  BugseeCreatedReport,
  BugseeReport,
  BugseeReportHandler,
  BugseeReportSnapshot,
  ReportPatch,
  ReportType,
} from './report/types';

export type { EventParams, EventParamValue, TraceValue } from './data/validate';

export { AttributeErrorCode, BugseeAttributeError } from './attributes/errors';
export type { AttributeReadValue, AttributeValue } from './attributes/validate';

export type { LogFilter } from './logs/filter';
export type { NetworkFilter, NetworkFilterEvent } from './network/filter';
export type { AddedNetworkEvent } from './network/add';

export type {
  Breadcrumb,
  BreadcrumbFilter,
  BreadcrumbLevel,
  BreadcrumbSnapshot,
} from './breadcrumbs/types';
export type { BreadcrumbUrlScrubber } from './breadcrumbs/url-scrub';
export { defaultBreadcrumbUrlScrubber } from './breadcrumbs/url-scrub';

export type { ExceptionOptions, ReportOptions } from './exceptions/options';
export { SpanStatus } from './apm/types';
export type { SpanAttribute } from './apm/types';
export type { BugseeSpan, BugseeTransaction } from './apm/span';
export { SpanErrorCode, BugseeSpanError } from './apm/types';
export { ErrorBoundary } from './exceptions/ErrorBoundary';
export type {
  ErrorBoundaryFallbackProps,
  ErrorBoundaryProps,
} from './exceptions/ErrorBoundary';
