@import XCTest;
@import Bugsee;
@import BugseeRNSupport;

/// Pins the iOS half of the exception-options wire shape and the backend
/// exception name contract. Mirrors the brief's case names.
@interface BGSRNExceptionsTests : XCTestCase
@end

@implementation BGSRNExceptionsTests

- (BGSRNExceptionOptions *)optionsFrom:(NSString *_Nullable)json {
  NSError *error = nil;
  BGSRNExceptionOptions *opts = [BGSRNExceptions loggingOptionsFromJSON:json error:&error];
  XCTAssertNotNil(opts, @"rejected %@: %@", json, error);
  XCTAssertNil(error);
  return opts;
}

- (void)assertBad:(NSString *_Nullable)json {
  NSError *error = nil;
  XCTAssertNil([BGSRNExceptions loggingOptionsFromJSON:json error:&error], @"accepted %@", json);
  XCTAssertNotNil(error, @"no error for %@", json);
  XCTAssertEqualObjects(error.domain, BGSRNExceptionsErrorDomain);
}

- (void)testABadDomainDoesNotDropAnExplicitVideoExclusion {
  NSString *json = @"{\"domain\": 5, \"videoIncluded\": false}";
  [self assertBad:json];
  BGSRNExceptionOptions *opts = [BGSRNExceptions loggingOptionsOrVideoOnlyFromJSON:json];
  XCTAssertNotNil(opts);
  XCTAssertTrue(opts.videoExcluded);
  XCTAssertNil([BGSRNExceptions loggingOptionsOrVideoOnlyFromJSON:@"{\"domain\": 5}"]);
  XCTAssertNil([BGSRNExceptions loggingOptionsOrVideoOnlyFromJSON:@"{\"domain\": 5, \"videoIncluded\": true}"]);
  XCTAssertNil([BGSRNExceptions loggingOptionsOrVideoOnlyFromJSON:nil]);
}

- (void)testTheNameIsTheBackendContract {
  XCTAssertEqualObjects(BGSRNReactNativeExceptionName, @"ReactNativeWebException");
}

- (void)testDomainIsKept {
  BGSRNExceptionOptions *opts = [self optionsFrom:@"{\"domain\":\"auth\"}"];
  XCTAssertEqualObjects(opts.domain, @"auth");
}

- (void)testNilJsonIsNilOptions {
  NSError *error = nil;
  XCTAssertNil([BGSRNExceptions loggingOptionsFromJSON:nil error:&error]);
  XCTAssertNil(error, @"nil text is not an error; it is no options");
}

- (void)testUnparseableJsonIsAnError {
  [self assertBad:@"{\"domain\":"];
  [self assertBad:@"[]"];
  [self assertBad:@"\"s\""];
  [self assertBad:@""];
  [self assertBad:@"not json"];
}

- (void)testANonStringDomainIsAnError {
  [self assertBad:@"{\"domain\":3}"];
}

- (void)testVideoIncludedFalseLeavesTheVideoOut {
  BGSRNExceptionOptions *opts = [self optionsFrom:@"{\"domain\":\"d\",\"videoIncluded\":false}"];
  XCTAssertTrue(opts.videoExcluded);
  NSDictionary *sdk = [BGSRNExceptions handledExceptionSDKOptions:opts];
  XCTAssertEqualObjects(sdk[BugseeReportOptionDomain], @"d");
  XCTAssertEqualObjects(sdk[BugseeReportOptionSkipFrames], @0);
  XCTAssertEqualObjects(sdk[BugseeReportOptionVideoIncluded], @NO);
  XCTAssertEqualObjects([BGSRNExceptions uploadSDKOptions:opts], @{BugseeReportOptionVideoIncluded : @NO});
}

- (void)testVideoIncludedTrueOrAbsentKeepsTheVideo {
  for (NSString *json in @[ @"{\"videoIncluded\":true}", @"{}", @"{\"domain\":\"d\"}" ]) {
    BGSRNExceptionOptions *opts = [self optionsFrom:json];
    XCTAssertFalse(opts.videoExcluded, @"%@", json);
    XCTAssertNil([BGSRNExceptions handledExceptionSDKOptions:opts][BugseeReportOptionVideoIncluded], @"%@", json);
    XCTAssertNil([BGSRNExceptions uploadSDKOptions:opts], @"%@", json);
  }
  XCTAssertNil([BGSRNExceptions uploadSDKOptions:nil]);
}

- (void)testANonBooleanVideoIncludedIsAnError {
  // The SDK counts only a boolean: 0 and 1 are numbers.
  [self assertBad:@"{\"videoIncluded\":0}"];
  [self assertBad:@"{\"videoIncluded\":1}"];
  [self assertBad:@"{\"videoIncluded\":\"false\"}"];
}

- (void)testUnknownKeysAreIgnored {
  BGSRNExceptionOptions *opts =
      [self optionsFrom:@"{\"domain\":\"d\",\"labels\":[\"a\"],\"includeVideo\":true,\"skipFrames\":2,\"extra\":true}"];
  XCTAssertEqualObjects(opts.domain, @"d");
  }

/// Malformed options say so in the bridge's own words, never the system
/// parser's, which can repeat the text it choked on.
- (void)testMalformedOptionsAreTheBridgesOwnMessage {
  NSError *error = nil;
  XCTAssertNil([BGSRNExceptions loggingOptionsFromJSON:@"{\"domain\": \"s3cret" error:&error]);
  XCTAssertEqualObjects(BGSRNErrorMessage(error), @"exception options are not a JSON object: malformed JSON");
}

@end
