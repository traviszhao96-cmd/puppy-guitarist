// np-probe — probe every known macOS now-playing metadata path in one run.
// Build: clang -fobjc-arc -framework Foundation -framework CoreAudio -framework ApplicationServices tools/np-probe.m -o /tmp/np-probe-bin
// Run:   /tmp/np-probe-bin            (single snapshot)
//        /tmp/np-probe-bin --watch    (poll until metadata appears or 90s)

#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <CoreAudio/CoreAudio.h>
#import <ApplicationServices/ApplicationServices.h>
#import <dlfcn.h>

static const double kPollSeconds = 90.0;

#pragma mark - MediaRemote

typedef void (*MRGetInfoFn)(dispatch_queue_t, void (^)(CFDictionaryRef));
typedef void (*MRGetPIDFn)(dispatch_queue_t, void (^)(int));
typedef void (*MRGetClientFn)(dispatch_queue_t, void (^)(id));
typedef void (*MRBoolFn)(dispatch_queue_t, void (^)(Boolean));

typedef struct {
    void *handle;
    MRGetInfoFn getInfo;
    MRGetPIDFn getPID;
    MRGetClientFn getClient;
    MRGetClientFn getDisplayName;
    MRBoolFn isPlaying;
} MR;

static MR mrLoad(void) {
    MR m = {0};
    m.handle = dlopen("/System/Library/PrivateFrameworks/MediaRemote.framework/MediaRemote", RTLD_NOW);
    if (!m.handle) return m;
    m.getInfo = dlsym(m.handle, "MRMediaRemoteGetNowPlayingInfo");
    m.getPID = dlsym(m.handle, "MRMediaRemoteGetNowPlayingApplicationPID");
    m.getClient = dlsym(m.handle, "MRMediaRemoteGetNowPlayingClient");
    m.getDisplayName = dlsym(m.handle, "MRMediaRemoteGetNowPlayingApplicationDisplayName");
    m.isPlaying = dlsym(m.handle, "MRMediaRemoteGetNowPlayingApplicationIsPlaying");
    return m;
}

static void spin(double seconds, volatile int *done) {
    NSDate *limit = [NSDate dateWithTimeIntervalSinceNow:seconds];
    while (!*done && [limit timeIntervalSinceNow] > 0) {
        [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode
                                 beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    }
}

static NSString *mrSnapshot(MR m) {
    if (!m.handle) return @"  MediaRemote: dlopen FAILED";
    NSMutableString *out = [NSMutableString string];
    dispatch_queue_t q = dispatch_get_global_queue(0, 0);

    if (m.getPID) {
        __block int pid = -1; __block volatile int done = 0;
        m.getPID(q, ^(int p) { pid = p; done = 1; });
        spin(2.0, &done);
        [out appendFormat:@"  nowPlaying PID      : %d%@\n", pid, done ? @"" : @" (timeout)"];
    }
    // NOTE: MRMediaRemoteGetNowPlayingClient / ...ApplicationDisplayName crash on macOS 27
    // when the OS denies clientProperties access (the block receives a garbage pointer).
    // They are intentionally not called; the denied client is visible in the framework log instead.
    if (m.isPlaying) {
        __block Boolean p = 0; __block volatile int done = 0;
        m.isPlaying(q, ^(Boolean v) { p = v; done = 1; });
        spin(2.0, &done);
        [out appendFormat:@"  isPlaying            : %d%@\n", p, done ? @"" : @" (timeout)"];
    }
    if (m.getInfo) {
        __block CFDictionaryRef info = NULL; __block volatile int done = 0;
        m.getInfo(q, ^(CFDictionaryRef v) { info = v; done = 1; });
        spin(2.0, &done);
        if (!info) {
            [out appendString:@"  nowPlaying info      : (null)\n"];
        } else {
            NSDictionary *d = (__bridge NSDictionary *)info;
            [out appendFormat:@"  nowPlaying info      : %lu keys\n", (unsigned long)d.count];
            for (NSString *k in [d.allKeys sortedArrayUsingSelector:@selector(compare:)]) {
                id v = d[k];
                NSString *s;
                if ([v isKindOfClass:[NSData class]]) {
                    s = [NSString stringWithFormat:@"<NSData %lu bytes>", (unsigned long)[(NSData *)v length]];
                } else if ([k containsString:@"Artwork"]) {
                    s = @"<artwork>";
                } else {
                    s = [v description];
                }
                [out appendFormat:@"    %-44s = %s\n", [k UTF8String], [s UTF8String]];
            }
            CFRelease(info);
        }
    }
    return out;
}

#pragma mark - CoreAudio process list

static NSString *audioSnapshot(void) {
    AudioObjectPropertyAddress addr = {kAudioHardwarePropertyProcessObjectList,
                                       kAudioObjectPropertyScopeGlobal,
                                       kAudioObjectPropertyElementMain};
    UInt32 size = 0;
    OSStatus st = AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &addr, 0, NULL, &size);
    if (st != noErr) return [NSString stringWithFormat:@"  CoreAudio process list: error %d\n", (int)st];

    int n = size / sizeof(AudioObjectID);
    AudioObjectID *objs = calloc(n, sizeof(AudioObjectID));
    AudioObjectGetPropertyData(kAudioObjectSystemObject, &addr, 0, NULL, &size, objs);

    NSMutableString *out = [NSMutableString string];
    int active = 0;
    for (int i = 0; i < n; i++) {
        pid_t pid = 0;
        AudioObjectPropertyAddress a1 = {kAudioProcessPropertyPID, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
        UInt32 s1 = sizeof(pid);
        if (AudioObjectGetPropertyData(objs[i], &a1, 0, NULL, &s1, &pid) != noErr) continue;

        UInt32 running = 0;
        AudioObjectPropertyAddress a3 = {kAudioProcessPropertyIsRunningOutput, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
        UInt32 s3 = sizeof(running);
        AudioObjectGetPropertyData(objs[i], &a3, 0, NULL, &s3, &running);
        if (!running) continue;
        active++;

        CFStringRef bundle = NULL;
        AudioObjectPropertyAddress a2 = {kAudioProcessPropertyBundleID, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
        UInt32 s2 = sizeof(bundle);
        AudioObjectGetPropertyData(objs[i], &a2, 0, NULL, &s2, &bundle);
        [out appendFormat:@"  OUTPUT-ACTIVE pid=%d bundle=%s\n",
                          pid, bundle ? [(__bridge NSString *)bundle UTF8String] : "?"];
        if (bundle) CFRelease(bundle);
    }
    free(objs);
    [out insertString:[NSString stringWithFormat:@"  audio-output-active processes: %d\n", active] atIndex:0];
    return out;
}

#pragma mark - Accessibility

static NSString *axSnapshot(pid_t neteasePid) {
    NSMutableString *out = [NSMutableString string];
    [out appendFormat:@"  AXIsProcessTrusted  : %d\n", AXIsProcessTrusted()];

    AXUIElementRef app = AXUIElementCreateApplication(neteasePid);
    if (!app) return [out stringByAppendingString:@"  AX app element: nil\n"];
    AXUIElementSetMessagingTimeout(app, 2.0);

    CFTypeRef wins = NULL;
    AXError e = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute, &wins);
    [out appendFormat:@"  AX windows attr     : %d\n", e];
    if (e != kAXErrorSuccess || !wins) {
        return [out stringByAppendingString:@"  (needs Accessibility permission, or no window)\n"];
    }

    CFArrayRef arr = (CFArrayRef)wins;
    CFIndex wc = CFArrayGetCount(arr);
    [out appendFormat:@"  AX window count     : %ld\n", (long)wc];

    // Shallow walk: depth 3, collect non-empty strings only
    int budget = 60;
    CFMutableArrayRef stack = CFArrayCreateMutable(NULL, 0, &kCFTypeArrayCallBacks);
    for (CFIndex i = 0; i < wc && budget > 0; i++) {
        CFArrayAppendValue(stack, CFArrayGetValueAtIndex(arr, i));
    }
    int depth = 0;
    while (CFArrayGetCount(stack) > 0 && budget > 0 && depth < 3) {
        CFIndex cnt = CFArrayGetCount(stack);
        CFMutableArrayRef next = CFArrayCreateMutable(NULL, 0, &kCFTypeArrayCallBacks);
        for (CFIndex i = 0; i < cnt && budget > 0; i++) {
            AXUIElementRef el = (AXUIElementRef)CFArrayGetValueAtIndex(stack, i);
            CFTypeRef role = NULL, title = NULL, value = NULL;
            AXUIElementCopyAttributeValue(el, kAXRoleAttribute, &role);
            AXUIElementCopyAttributeValue(el, kAXTitleAttribute, &title);
            AXUIElementCopyAttributeValue(el, kAXValueAttribute, &value);

            NSString *ts = title ? (__bridge NSString *)title : nil;
            NSString *vs = value ? [[(__bridge id)value description] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] : nil;
            BOOL meaningful = (ts.length > 0 && ![ts isEqualToString:@"AXApplication"]) ||
                              (vs.length > 0 && vs.length < 120);
            if (meaningful) {
                [out appendFormat:@"    [%s] title=%@ value=%@\n",
                    role ? [(__bridge NSString *)role UTF8String] : "?",
                    ts.length ? ts : @"-",
                    (vs.length ? vs : @"-")];
                budget--;
            }
            if (role) CFRelease(role);
            if (title) CFRelease(title);
            if (value) CFRelease(value);

            CFTypeRef kids = NULL;
            if (AXUIElementCopyAttributeValue(el, kAXChildrenAttribute, &kids) == kAXErrorSuccess && kids) {
                CFArrayRef ka = (CFArrayRef)kids;
                for (CFIndex j = 0; j < CFArrayGetCount(ka); j++) {
                    CFArrayAppendValue(next, CFArrayGetValueAtIndex(ka, j));
                }
                CFRelease(kids);
            }
        }
        CFRelease(stack);
        stack = next;
        depth++;
    }
    CFRelease(stack);
    CFRelease(wins);
    CFRelease(app);
    return out;
}

#pragma mark - main

static pid_t neteasePid(void) {
    NSArray *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.netease.163music"];
    return apps.count ? [apps.firstObject processIdentifier] : -1;
}

int main(int argc, const char *argv[]) {
    BOOL watch = (argc > 1 && strcmp(argv[1], "--watch") == 0);
    MR mr = mrLoad();

    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:kPollSeconds];
    int attempt = 0;
    while (1) {
        attempt++;
        NSDateFormatter *f = [NSDateFormatter new];
        f.dateFormat = @"HH:mm:ss";
        pid_t npPid = neteasePid();

        NSMutableString *rep = [NSMutableString string];
        [rep appendFormat:@"\n=== probe #%d  %@ ===\n", attempt, [f stringFromDate:[NSDate date]]];
        [rep appendFormat:@"netease running      : %@ (pid %d)\n", npPid > 0 ? @"yes" : @"no", npPid];
        [rep appendString:@"[MediaRemote]\n"];
        [rep appendString:mrSnapshot(mr)];
        [rep appendString:@"[CoreAudio]\n"];
        [rep appendString:audioSnapshot()];
        if (npPid > 0) {
            [rep appendString:@"[Accessibility]\n"];
            [rep appendString:axSnapshot(npPid)];
        }
        printf("%s", [rep UTF8String]);
        fflush(stdout);

        BOOL gotInfo = [rep containsString:@"nowPlaying info      : (null)"] == NO &&
                       [rep containsString:@"keys"] &&
                       [rep containsString:@"can't"];
        BOOL hasTitle = [rep containsString:@"kMRMediaRemoteNowPlayingInfoTitle"];
        BOOL axWorks = [rep containsString:@"AX window count     :"] &&
                       ![rep containsString:@"AX windows attr     : -25211"];

        if (!watch || hasTitle || axWorks) break;
        if ([deadline timeIntervalSinceNow] <= 0) {
            printf("\n(no metadata within %.0fs; player may not be running)\n", kPollSeconds);
            break;
        }
        (void)gotInfo;
        sleep(3);
    }
    return 0;
}