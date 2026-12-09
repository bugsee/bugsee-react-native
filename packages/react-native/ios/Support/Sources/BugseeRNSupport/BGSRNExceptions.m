#import "BGSRNExceptions.h"

#import "BGSRNErrorMessage.h"
#import "BGSRNJSON.h"

NSString *const BGSRNReactNativeExceptionName = @"ReactNativeWebException";
NSErrorDomain const BGSRNExceptionsErrorDomain = @"BGSRNExceptionsErrorDomain";

/// Hands `made` to the caller's out-parameter. Every error this file makes is
/// built inline, with a string-literal description, so the scanner
/// (`scripts/raw-messages.ts`) can see that no value goes into it.
static id Fail(NSError **out, NSError *made) {
  if (out != NULL) {
    *out = made;
  }
  return nil;
}

@implementation BGSRNExceptionOptions
@end

@implementation BGSRNExceptions

+ (BGSRNExceptionOptions *)loggingOptionsFromJSON:(NSString *)json error:(NSError **)error {
  if (json == nil) {
    if (error != NULL) {
      *error = nil;
    }
    return nil;
  }

  NSError *parseError = nil;
  NSDictionary<NSString *, id> *object = BGSRNJSONObject(json, &parseError);
  if (object == nil) {
    return Fail(error, [NSError errorWithDomain:BGSRNExceptionsErrorDomain
                                           code:1
                                       userInfo:@{
                                           NSLocalizedDescriptionKey : @"exception options are not a JSON object",
                                           NSUnderlyingErrorKey : parseError ?: NSNull.null,
                                       }]);
  }

  BGSRNExceptionOptions *opts = [BGSRNExceptionOptions new];

  id domain = object[@"domain"];
  if (domain != nil) {
    if (![domain isKindOfClass:NSString.class]) {
      return Fail(error, [NSError errorWithDomain:BGSRNExceptionsErrorDomain
                                             code:1
                                         userInfo:@{NSLocalizedDescriptionKey : @"domain must be a string"}]);
    }
    opts.domain = (NSString *)domain;
  }

  id videoIncluded = object[@"videoIncluded"];
  if (videoIncluded != nil) {
    // Only a real boolean counts, as for the SDK: `0` and `1` are numbers.
    if (![videoIncluded isKindOfClass:NSNumber.class] ||
        CFGetTypeID((__bridge CFTypeRef)videoIncluded) != CFBooleanGetTypeID()) {
      return Fail(error, [NSError errorWithDomain:BGSRNExceptionsErrorDomain
                                             code:1
                                         userInfo:@{NSLocalizedDescriptionKey : @"videoIncluded must be a boolean"}]);
    }
    opts.videoExcluded = ![(NSNumber *)videoIncluded boolValue];
  }

  // Unknown keys (labels, includeVideo, skipFrames, …) are ignored: JS already
  // rejects them, and a future key must not refuse a report the facade sent.
  if (error != NULL) {
    *error = nil;
  }
  return opts;
}

+ (BGSRNExceptionOptions *)loggingOptionsOrVideoOnlyFromJSON:(NSString *)json {
  BGSRNExceptionOptions *opts = [self loggingOptionsFromJSON:json error:NULL];
  if (opts != nil || json == nil) {
    return opts;
  }
  // The options were refused as a whole (say, a bad `domain`). An explicit
  // `videoIncluded: false` still stands: a privacy request must not fail open.
  NSDictionary<NSString *, id> *object = BGSRNJSONObject(json, NULL);
  id videoIncluded = object[@"videoIncluded"];
  if ([videoIncluded isKindOfClass:NSNumber.class] &&
      CFGetTypeID((__bridge CFTypeRef)videoIncluded) == CFBooleanGetTypeID() &&
      ![(NSNumber *)videoIncluded boolValue]) {
    opts = [BGSRNExceptionOptions new];
    opts.videoExcluded = YES;
  }
  return opts;
}

+ (NSDictionary<NSString *, id> *)handledExceptionSDKOptions:(BGSRNExceptionOptions *)options {
  NSMutableDictionary<NSString *, id> *out = [NSMutableDictionary dictionaryWithCapacity:3];
  if (options.domain != nil) {
    out[BugseeReportOptionDomain] = options.domain;
  }
  out[BugseeReportOptionSkipFrames] = @0;
  if (options.videoExcluded) {
    out[BugseeReportOptionVideoIncluded] = @NO;
  }
  return out;
}

+ (NSDictionary<NSString *, id> *)uploadSDKOptions:(BGSRNExceptionOptions *)options {
  return options.videoExcluded ? @{BugseeReportOptionVideoIncluded : @NO} : nil;
}

@end
