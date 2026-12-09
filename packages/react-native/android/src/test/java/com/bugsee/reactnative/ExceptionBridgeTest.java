package com.bugsee.reactnative;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import androidx.annotation.Nullable;

import org.junit.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The plain-Java exception bridge: class-name contract, options shape, and
 * never-throwing send paths. No React Native, no device.
 */
public class ExceptionBridgeTest {

    private static final class RecordingSdk implements ExceptionBridge.Sdk {
        final List<Call> calls = new ArrayList<>();
        @Nullable RuntimeException throwOnNext;

        static final class Call {
            final String kind;
            final Throwable throwable;
            @Nullable final String domain;
            final boolean videoIncluded;
            @Nullable final Map<String, Object> options;

            Call(
                    final String kind,
                    final Throwable throwable,
                    @Nullable final String domain,
                    final boolean videoIncluded,
                    @Nullable final Map<String, Object> options
            ) {
                this.kind = kind;
                this.throwable = throwable;
                this.domain = domain;
                this.videoIncluded = videoIncluded;
                this.options = options;
            }
        }

        @Override
        public void logException(
                final Throwable t,
                @Nullable final String domain,
                final boolean videoIncluded
        ) {
            calls.add(new Call("handled", t, domain, videoIncluded, null));
            if (throwOnNext != null) {
                final RuntimeException e = throwOnNext;
                throwOnNext = null;
                throw e;
            }
        }

        @Override
        public void logUnhandledException(final Throwable t, @Nullable final Map<String, Object> options) {
            calls.add(new Call("unhandled", t, null, true, options));
            if (throwOnNext != null) {
                final RuntimeException e = throwOnNext;
                throwOnNext = null;
                throw e;
            }
        }
    }

    @Test
    public void theClassNameIsTheBackendContract() {
        assertEquals(
                "com.bugsee.reactnative.ReactNativeWebException",
                ReactNativeWebException.class.getName());
        assertTrue(ReactNativeWebException.class.getSimpleName().contains("ReactNativeWebException"));
    }

    @Test
    public void theReasonIsThePayloadVerbatim() {
        // Non-BMP (U+1F600 grinning face) plus surrounding whitespace that must
        // survive: the backend parses the reason as JSON after stripping a
        // class-name prefix, so a trimmed or re-encoded message would break it.
        final String payload = "  {\"m\":\"\uD83D\uDE00\"}  ";
        final ReactNativeWebException ex = new ReactNativeWebException(payload);
        assertEquals(payload, ex.getMessage());
    }

    @Test
    public void handledGoesToLogExceptionWithItsDomain() throws Exception {
        final RecordingSdk sdk = new RecordingSdk();
        final String payload = "{\"name\":\"Error\",\"message\":\"x\"}";
        final String optionsJson = "{\"domain\":\"auth\"}";
        ExceptionBridge.logHandled(sdk, payload, optionsJson);
        assertEquals(1, sdk.calls.size());
        final RecordingSdk.Call call = sdk.calls.get(0);
        assertEquals("handled", call.kind);
        assertTrue(call.throwable instanceof ReactNativeWebException);
        assertEquals(payload, call.throwable.getMessage());
        assertEquals("auth", call.domain);
    }

    @Test
    public void unhandledGoesToLogUnhandledExceptionWithoutOptions() {
        final RecordingSdk sdk = new RecordingSdk();
        final String payload = "{\"name\":\"Error\",\"message\":\"fatal\"}";
        ExceptionBridge.logUnhandled(sdk, payload);
        assertEquals(1, sdk.calls.size());
        final RecordingSdk.Call call = sdk.calls.get(0);
        assertEquals("unhandled", call.kind);
        assertTrue(call.throwable instanceof ReactNativeWebException);
        assertEquals(payload, call.throwable.getMessage());
        assertNull(call.options);
    }

    @Test
    public void theDomainIsReadFromTheOptions() throws Exception {
        assertEquals("d", ExceptionBridge.domain("{\"domain\":\"d\"}"));
    }

    @Test
    public void everyOtherOptionKeyIsDropped() throws Exception {
        assertEquals("d", ExceptionBridge.domain(
                "{\"domain\":\"d\",\"labels\":[\"a\"],\"includeVideo\":true,\"skipFrames\":2}"));
        assertNull(ExceptionBridge.domain("{\"labels\":[\"a\"],\"includeVideo\":true}"));
    }

    @Test
    public void nullOptionsTextIsNoDomain() throws Exception {
        assertNull(ExceptionBridge.domain(null));
    }

    @Test
    public void unparseableOptionsStillSendTheException() {
        final RecordingSdk sdk = new RecordingSdk();
        final String payload = "{\"name\":\"Error\",\"message\":\"still\"}";
        ExceptionBridge.logHandled(sdk, payload, "not-json");
        assertEquals(1, sdk.calls.size());
        final RecordingSdk.Call call = sdk.calls.get(0);
        assertEquals("handled", call.kind);
        assertEquals(payload, call.throwable.getMessage());
        assertNull(call.domain);
    }

    @Test
    public void videoIncludedIsOnUnlessExplicitlyFalse() throws Exception {
        assertTrue(ExceptionBridge.videoIncluded(null));
        assertTrue(ExceptionBridge.videoIncluded("{}"));
        assertTrue(ExceptionBridge.videoIncluded("{\"videoIncluded\":true}"));
        assertEquals(false, ExceptionBridge.videoIncluded("{\"videoIncluded\":false}"));
        // The old, never-applied key is not an alias.
        assertTrue(ExceptionBridge.videoIncluded("{\"includeVideo\":false}"));
    }

    @Test
    public void aWronglyTypedVideoIncludedIsABadJson() {
        try {
            ExceptionBridge.videoIncluded("{\"videoIncluded\":0}");
            fail("expected BadJson for a number: the SDK counts only a boolean");
        } catch (final BridgeJson.BadJson expected) {
            // Reached.
        }
    }

    @Test
    public void handledCarriesVideoIncludedFalseToTheSdk() {
        final RecordingSdk sdk = new RecordingSdk();
        ExceptionBridge.logHandled(sdk, "{}", "{\"domain\":\"d\",\"videoIncluded\":false}");
        assertEquals("d", sdk.calls.get(0).domain);
        assertEquals(false, sdk.calls.get(0).videoIncluded);
    }

    @Test
    public void handledHonoursVideoExcludedEvenWhenTheDomainIsBad() {
        final RecordingSdk sdk = new RecordingSdk();
        ExceptionBridge.logHandled(sdk, "{}", "{\"domain\":5,\"videoIncluded\":false}");
        assertEquals(1, sdk.calls.size());
        assertEquals(false, sdk.calls.get(0).videoIncluded);
    }

    @Test
    public void handledKeepsTheVideoWhenTheOptionsAreBad() {
        final RecordingSdk sdk = new RecordingSdk();
        ExceptionBridge.logHandled(sdk, "{}", "{\"videoIncluded\":\"no\"}");
        assertEquals(1, sdk.calls.size());
        assertTrue(sdk.calls.get(0).videoIncluded);
    }

    @Test
    public void uploadOptionsAreNullUnlessTheVideoIsLeftOut() {
        assertNull(ExceptionBridge.uploadOptions(null));
        assertNull(ExceptionBridge.uploadOptions("{}"));
        assertNull(ExceptionBridge.uploadOptions("{\"videoIncluded\":true}"));
        assertNull(ExceptionBridge.uploadOptions("not-json"));
        final Map<String, Object> options = ExceptionBridge.uploadOptions("{\"videoIncluded\":false}");
        assertEquals(1, options.size());
        assertEquals(Boolean.FALSE, options.get("videoIncluded"));
    }

    @Test
    public void aWronglyTypedDomainIsABadJson() {
        try {
            ExceptionBridge.domain("{\"domain\":3}");
            fail("expected BadJson for a non-string domain");
        } catch (final BridgeJson.BadJson expected) {
            // Reached: a number is not a String domain.
        }
    }

    @Test
    public void aThrowingSdkDoesNotEscape() {
        final RecordingSdk sdk = new RecordingSdk();
        sdk.throwOnNext = new RuntimeException("handled boom");
        ExceptionBridge.logHandled(sdk, "{}", null);
        assertEquals(1, sdk.calls.size());

        sdk.throwOnNext = new RuntimeException("unhandled boom");
        ExceptionBridge.logUnhandled(sdk, "{}");
        assertEquals(2, sdk.calls.size());
    }
}
