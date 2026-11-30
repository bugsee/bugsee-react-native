#import "BGSRNReportDeadlines.h"

const int64_t BGSRNLiveDeadlineMs = 25000;
const int64_t BGSRNRecoveryDeadlineMs = 2500;

int64_t BGSRNDeadlineMs(BOOL completionAwaited) {
  return completionAwaited ? BGSRNLiveDeadlineMs : BGSRNRecoveryDeadlineMs;
}

BOOL BGSRNReportCompletionAwaited(Class sdk) {
  // By name: the pinned SDK's headers may not declare it yet.
  SEL awaited = NSSelectorFromString(@"reportHandlerCompletionAwaited");
  if (sdk != Nil && [sdk respondsToSelector:awaited]) {
    BOOL (*answer)(id, SEL) =
        (BOOL (*)(id, SEL))[sdk methodForSelector:awaited];
    return answer(sdk, awaited);
  }
  return NSThread.isMainThread;
}
