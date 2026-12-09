#import <Foundation/Foundation.h>
// Not `@import Bugsee;`: this header is included from ObjC++, where C++ modules
// are off on both delivery paths and a module import is a hard error.
#import <Bugsee/Bugsee.h>

NS_ASSUME_NONNULL_BEGIN

/// The backend routes React Native JS exceptions on this exact substring
/// (`'ReactNativeWebException' in name`). Never rename it.
FOUNDATION_EXPORT NSString *const BGSRNReactNativeExceptionName;

FOUNDATION_EXPORT NSErrorDomain const BGSRNExceptionsErrorDomain;

/// The wire options of one handled exception, or of one `upload`: `domain` and
/// `videoIncluded`. They reach the SDK as the per-call options dictionary of
/// iOS 7.2.0 (`BugseeReportOptionDomain`, `BugseeReportOptionSkipFrames`,
/// `BugseeReportOptionVideoIncluded`). Labels and `includeVideo` are not options
/// (labels are set through a report handler; `includeVideo` was never applied).
@interface BGSRNExceptionOptions : NSObject
@property (nonatomic, copy, nullable) NSString *domain;
/// YES only for an explicit `"videoIncluded": false`: the report leaves its
/// captured video out. Absent or `true` keeps it, which is the SDK default.
@property (nonatomic, assign) BOOL videoExcluded;
@end

@interface BGSRNExceptions : NSObject

/// `{domain?, videoIncluded?}` as `BGSRNExceptionOptions`. nil for nil text.
/// Unparseable text, a wrongly typed domain or a `videoIncluded` that is not a
/// boolean → nil and `*error`. Other keys are ignored.
+ (nullable BGSRNExceptionOptions *)loggingOptionsFromJSON:(nullable NSString *)json
                                                     error:(NSError *_Nullable *_Nullable)error;

/// Like `loggingOptionsFromJSON:`, but options refused as a whole (a bad
/// `domain`, say) still yield an options object carrying an explicit
/// `videoIncluded: false`, so a privacy request never fails open. nil for nil
/// text, or refused text without such a `false`.
+ (nullable BGSRNExceptionOptions *)loggingOptionsOrVideoOnlyFromJSON:(nullable NSString *)json;

/// The per-call options dictionary of `+logException:reason:options:completion:`:
/// the domain when there is one, `skipFrames` 0, and `videoIncluded` `@NO` only
/// when the video is left out. `options` may be nil.
+ (NSDictionary<NSString *, id> *)handledExceptionSDKOptions:(nullable BGSRNExceptionOptions *)options;

/// The per-call options dictionary of `+uploadWithSummary:…options:`: only
/// `videoIncluded` `@NO`, and nil when nothing is left out (the SDK default).
+ (nullable NSDictionary<NSString *, id> *)uploadSDKOptions:(nullable BGSRNExceptionOptions *)options;

@end

NS_ASSUME_NONNULL_END
