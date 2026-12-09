@import XCTest;
@import BugseeRNSupport;

/// Stand-ins for the SDK's `Bugsee` class: one that answers
/// `+reportHandlerCompletionAwaited` (an SDK with bugsee-cocoa#355) and one
/// that does not (up to iOS SDK 7.1.0).
static BOOL gAnsweringSdkAwaits;

@interface BGSRNAnsweringSdk : NSObject
@end
@implementation BGSRNAnsweringSdk
+ (BOOL)reportHandlerCompletionAwaited {
  return gAnsweringSdkAwaits;
}
@end

@interface BGSRNSilentSdk : NSObject
@end
@implementation BGSRNSilentSdk
@end

/// The right name, the wrong type: calling it as a BOOL getter would be
/// undefined behaviour.
@interface BGSRNWronglyTypedSdk : NSObject
@end
@implementation BGSRNWronglyTypedSdk
+ (NSNumber *)reportHandlerCompletionAwaited {
  return @NO;
}
@end

/// The last iOS SDK that does not answer `+reportHandlerCompletionAwaited`:
/// live handlers on main.
static NSString *const kLastIosSdkWithoutTheAnswer = @"7.1.0";

/// Whether `version` is after `base`, by MAJOR.MINOR.PATCH only: a prerelease
/// counts as its version (7.2.0-beta1 as 7.2.0), so the comparison never
/// depends on how a suffix sorts.
static BOOL VersionIsAfter(NSString *version, NSString *base) {
  NSArray<NSString *> *(^core)(NSString *) = ^NSArray<NSString *> *(NSString *v) {
    return [[v componentsSeparatedByString:@"-"].firstObject
        componentsSeparatedByString:@"."];
  };
  NSArray<NSString *> *a = core(version);
  NSArray<NSString *> *b = core(base);
  for (NSUInteger i = 0; i < MAX(a.count, b.count); i++) {
    const NSInteger x = i < a.count ? a[i].integerValue : 0;
    const NSInteger y = i < b.count ? b[i].integerValue : 0;
    if (x != y) {
      return x > y;
    }
  }
  return NO;
}

/// Async and waited for: a `dispatch_sync` runs its block on the calling
/// thread, main here.
static BOOL AwaitedOffMain(Class sdk) {
  __block BOOL awaited = YES;
  __block BOOL wasMain = YES;
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
    wasMain = NSThread.isMainThread;
    awaited = BGSRNReportCompletionAwaited(sdk);
    dispatch_semaphore_signal(done);
  });
  dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
  NSCAssert(!wasMain, @"AwaitedOffMain ran on main");
  return awaited;
}

/// The deadline JS gets for a handle must land inside the SDK's cap for the
/// path it is on. Overshooting is not a softer failure: the SDK proceeds
/// without us, and whatever JS writes after that goes to a report that has
/// already moved on.
@interface BGSRNReportDeadlinesTests : XCTestCase
@end

@implementation BGSRNReportDeadlinesTests

/// Live reports have a 30 s per-handler cap; recovered ones a 3 s cap. Each
/// deadline stops short of its cap.
- (void)testAnAwaitedCompletionIsLiveAndAnUnawaitedOneIsRecovery {
  XCTAssertEqual(BGSRNLiveDeadlineMs, 25000);
  XCTAssertEqual(BGSRNRecoveryDeadlineMs, 2500);
  XCTAssertEqual(BGSRNDeadlineMs(YES), 25000);
  XCTAssertEqual(BGSRNDeadlineMs(NO), 2500);
}

/// An SDK with bugsee-cocoa#355 calls live handlers on its own queue, not
/// main, and says which path a call is on. Its answer is taken whatever the
/// thread.
- (void)testAnSdkThatAnswersIsAskedWhateverTheThread {
  XCTAssertTrue(BGSRNReportSdkAnswersCompletionAwaited([BGSRNAnsweringSdk class]));
  gAnsweringSdkAwaits = YES;
  XCTAssertTrue(BGSRNReportCompletionAwaited([BGSRNAnsweringSdk class]));
  XCTAssertTrue(AwaitedOffMain([BGSRNAnsweringSdk class]),
                @"live, on the SDK's handler queue");
  gAnsweringSdkAwaits = NO;
  XCTAssertFalse(BGSRNReportCompletionAwaited([BGSRNAnsweringSdk class]),
                 @"not awaited, even on main");
  XCTAssertFalse(AwaitedOffMain([BGSRNAnsweringSdk class]));
}

/// Up to iOS SDK 7.1.0 the SDK says nothing, and calls live handlers on main
/// and recovery ones off it.
- (void)testAnSdkWithoutTheAnswerIsReadByTheThread {
  XCTAssertFalse(BGSRNReportSdkAnswersCompletionAwaited([BGSRNSilentSdk class]));
  XCTAssertFalse(BGSRNReportSdkAnswersCompletionAwaited(Nil));
  XCTAssertTrue(BGSRNReportCompletionAwaited([BGSRNSilentSdk class]));
  XCTAssertFalse(AwaitedOffMain([BGSRNSilentSdk class]));
  XCTAssertTrue(BGSRNReportCompletionAwaited(Nil));
  XCTAssertFalse(AwaitedOffMain(Nil));
}

/// A method by that name that is not a BOOL getter (here it returns an
/// object) is not called: it counts as no answer, and the thread answers.
- (void)testAMethodByThatNameThatIsNotABoolGetterIsNoAnswer {
  XCTAssertFalse(BGSRNReportSdkAnswersCompletionAwaited([BGSRNWronglyTypedSdk class]));
  XCTAssertTrue(BGSRNReportCompletionAwaited([BGSRNWronglyTypedSdk class]));
  XCTAssertFalse(AwaitedOffMain([BGSRNWronglyTypedSdk class]));
}

- (void)testVersionsCompareByTheirNumbers {
  XCTAssertTrue(VersionIsAfter(@"7.2.0", @"7.1.0"));
  XCTAssertTrue(VersionIsAfter(@"7.1.1", @"7.1.0"));
  XCTAssertTrue(VersionIsAfter(@"7.10.0", @"7.9.0"));
  XCTAssertTrue(VersionIsAfter(@"7.2.0-beta1", @"7.1.0"));
  XCTAssertFalse(VersionIsAfter(@"7.1.0", @"7.1.0"));
  XCTAssertFalse(VersionIsAfter(@"7.1.0-beta2", @"7.1.0"),
                 @"a prerelease counts as its version");
  XCTAssertFalse(VersionIsAfter(@"7.0.1", @"7.1.0"));
}

/// The pin bump's tripwire. The SDK is asked by selector NAME and type, so
/// nothing else notices if it names or types the property differently: live
/// reports would quietly fall back to the thread, which on such an SDK says
/// "recovery" and gives JS 2.5 s instead of 25. If this fails on a pin bump:
/// an SDK that still calls live handlers on main (a 7.1.x patch, say) moves
/// `kLastIosSdkWithoutTheAnswer` up; one that renamed or retyped the property
/// needs `BGSRNReportCompletionAwaited` changed to match.
- (void)testThePinnedSdkAnswersExactlyWhenItIsAfterTheLastOneWithoutTheAnswer {
  NSString *root = @__FILE__;
  // <file>, BugseeRNSupportTests, Tests, Support, ios, react-native, packages.
  for (int i = 0; i < 7; i++) {
    root = root.stringByDeletingLastPathComponent;
  }
  NSData *data = [NSData
      dataWithContentsOfFile:[root stringByAppendingPathComponent:@"native-versions.json"]];
  XCTAssertNotNil(data, @"native-versions.json under %@", root);
  NSString *pin =
      [NSJSONSerialization JSONObjectWithData:data options:0 error:nil][@"ios"][@"sdk"];
  XCTAssertNotNil(pin);
  Class sdk = NSClassFromString(@"Bugsee");
  XCTAssertNotNil(sdk);
  const BOOL answers = BGSRNReportSdkAnswersCompletionAwaited(sdk);
  XCTAssertEqual(answers, VersionIsAfter(pin, kLastIosSdkWithoutTheAnswer),
                 @"the pinned iOS SDK %@ %@ +(BOOL)reportHandlerCompletionAwaited",
                 pin, answers ? @"answers" : @"does not answer");
  // Off main and outside a live handler call, nothing is awaited, on either
  // kind of SDK.
  XCTAssertFalse(AwaitedOffMain(sdk));
}

@end
