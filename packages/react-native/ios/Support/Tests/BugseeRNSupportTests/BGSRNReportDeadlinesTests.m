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
  XCTAssertTrue(BGSRNReportCompletionAwaited([BGSRNSilentSdk class]));
  XCTAssertFalse(AwaitedOffMain([BGSRNSilentSdk class]));
  XCTAssertTrue(BGSRNReportCompletionAwaited(Nil));
  XCTAssertFalse(AwaitedOffMain(Nil));
}

/// The pin bump's tripwire. The SDK is asked by selector NAME, so nothing
/// else notices if it names the property differently: live reports would
/// quietly fall back to the thread, which on such an SDK says "recovery" and
/// gives JS 2.5 s instead of 25. iOS SDK 7.1.0 does not answer it; a pin after
/// it must (bugsee-cocoa#355). If this fails on a pin bump: an SDK that still
/// calls live handlers on main needs the version below raised; one that
/// renamed the property needs the name in `BGSRNReportCompletionAwaited`
/// fixed.
- (void)testThePinnedSdkAnswersTheSignalExactlyWhenItIsNewerThan710 {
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
  const BOOL answers =
      [sdk respondsToSelector:NSSelectorFromString(@"reportHandlerCompletionAwaited")];
  const BOOL after710 =
      [pin compare:@"7.1.0" options:NSNumericSearch] == NSOrderedDescending;
  XCTAssertEqual(answers, after710,
                 @"the pinned iOS SDK %@ %@ +reportHandlerCompletionAwaited", pin,
                 answers ? @"answers" : @"does not answer");
  // Off main and outside a live handler call, nothing is awaited, on either
  // kind of SDK.
  XCTAssertFalse(AwaitedOffMain(sdk));
}

@end
