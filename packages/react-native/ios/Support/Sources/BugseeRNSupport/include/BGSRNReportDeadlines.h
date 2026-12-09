#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// How long JS gets to handle one report callback on iOS.
///
/// Two paths (`BugseeSPI.h`, `BGSReportHandler`):
///
/// - LIVE: a report raised by the running app. The SDK waits for each
///   completion, capped at 30 s per handler. Up to iOS SDK 7.1.0 it calls the
///   handlers on the MAIN thread; with bugsee-cocoa#355 on a serial SDK queue,
///   never main. The JS deadline sits 5 s inside that cap: past it the SDK
///   proceeds without us, and anything JS writes afterwards lands on a report
///   that has moved on. The SDK's 30 s start when it queues the call, so a
///   wait for main (or for its handler queue, behind another report's
///   handler) counts against them and can eat into those 5 s; it cannot be
///   observed here.
/// - RECOVERY: a report recovered on the next launch. Handlers run OFF main,
///   in a bounded 3 s window, and the SDK does NOT wait for the completion --
///   but it re-persists the report when a late completion arrives, until the
///   bundle is assembled. So, unlike Android, recovery still goes to JS, with
///   a deadline inside that 3 s window. JS edits there are best-effort, but
///   real.
///
/// Which one a call is on comes from `BGSRNReportCompletionAwaited`.
///
/// Fixed, not derived from an option: iOS exposes no per-handler timeout
/// option (Android's `ReportHandlerCallbackTimeout` has no counterpart).

/// 5 s inside the SDK's 30 s per-handler cap on the live path.
FOUNDATION_EXPORT const int64_t BGSRNLiveDeadlineMs;

/// 0.5 s inside the SDK's 3 s bounded window on the recovery path.
FOUNDATION_EXPORT const int64_t BGSRNRecoveryDeadlineMs;

/// The deadline for a dispatch whose completion the SDK waits for (live) or
/// does not (recovery).
///
/// Takes the path as an argument, rather than asking for it itself, so the
/// rule is testable; the caller passes `BGSRNReportCompletionAwaited`.
FOUNDATION_EXPORT int64_t BGSRNDeadlineMs(BOOL completionAwaited);

/// Whether the SDK waits for the completion of the handler call running on
/// this thread: the LIVE path. Call it synchronously in the handler, before
/// anything hops.
///
/// `sdk` is the SDK's `Bugsee` class (a test passes a stand-in). An SDK that
/// answers `+reportHandlerCompletionAwaited` (`Bugsee.SPI`, bugsee-cocoa#355)
/// is asked: it no longer calls live handlers on main, so the thread cannot
/// tell. One that does not (up to 7.1.0) calls live handlers on the main
/// thread and recovery ones off it, so the thread answers. Looked up at run
/// time, so this builds against either; a method by that name that is not a
/// `BOOL` getter counts as no answer.
FOUNDATION_EXPORT BOOL BGSRNReportCompletionAwaited(Class _Nullable sdk);

/// Whether `BGSRNReportCompletionAwaited` takes `sdk`'s own answer: `sdk` has
/// the class method `+reportHandlerCompletionAwaited`, taking nothing and
/// returning `BOOL`.
FOUNDATION_EXPORT BOOL BGSRNReportSdkAnswersCompletionAwaited(Class _Nullable sdk);

NS_ASSUME_NONNULL_END
