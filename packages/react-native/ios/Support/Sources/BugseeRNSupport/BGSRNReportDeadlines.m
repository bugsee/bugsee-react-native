#import "BGSRNReportDeadlines.h"

#import <objc/runtime.h>

const int64_t BGSRNLiveDeadlineMs = 25000;
const int64_t BGSRNRecoveryDeadlineMs = 2500;

int64_t BGSRNDeadlineMs(BOOL completionAwaited) {
  return completionAwaited ? BGSRNLiveDeadlineMs : BGSRNRecoveryDeadlineMs;
}

// By name: the pinned SDK's headers may not declare it yet.
static SEL BGSRNAwaitedSelector(void) {
  return NSSelectorFromString(@"reportHandlerCompletionAwaited");
}

// The class method, only if it is the BOOL getter this file calls it as:
// anything else under that name is not called through a `BOOL (*)(id, SEL)`
// cast.
static Method BGSRNAwaitedMethod(Class sdk) {
  if (sdk == Nil) {
    return NULL;
  }
  Method method = class_getClassMethod(sdk, BGSRNAwaitedSelector());
  if (method == NULL || method_getNumberOfArguments(method) != 2) {
    return NULL;
  }
  char returnType[8] = {0};
  method_getReturnType(method, returnType, sizeof returnType);
  return strcmp(returnType, @encode(BOOL)) == 0 ? method : NULL;
}

BOOL BGSRNReportSdkAnswersCompletionAwaited(Class sdk) {
  return BGSRNAwaitedMethod(sdk) != NULL;
}

BOOL BGSRNReportCompletionAwaited(Class sdk) {
  Method method = BGSRNAwaitedMethod(sdk);
  if (method != NULL) {
    BOOL (*answer)(id, SEL) =
        (BOOL (*)(id, SEL))method_getImplementation(method);
    return answer(sdk, BGSRNAwaitedSelector());
  }
  return NSThread.isMainThread;
}
