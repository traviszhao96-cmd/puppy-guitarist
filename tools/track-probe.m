// track-probe — read the NetEase Music now-playing strip through the Accessibility API
// and emit structured JSON.
//
// Build (must be signed + granted Accessibility to read another app's UI):
//   clang -fobjc-arc -framework Foundation -framework AppKit -framework ApplicationServices \
//         tools/track-probe.m -o <inside a signed .app bundle>/Contents/MacOS/track-probe
// Run:
//   track-probe            # one snapshot
//   track-probe --watch    # poll every 2s, print one line per track change

#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

static NSString *const kBundle = @"com.netease.163music";

#pragma mark - AX primitives

static NSString *axStr(AXUIElementRef el, CFStringRef attr) {
    CFTypeRef v = NULL;
    if (AXUIElementCopyAttributeValue(el, attr, &v) != kAXErrorSuccess || !v) return nil;
    id obj = (__bridge id)v;
    NSString *s = nil;
    if ([obj isKindOfClass:[NSString class]]) s = [NSString stringWithString:(NSString *)obj];
    else if ([obj isKindOfClass:[NSNumber class]]) s = [(NSNumber *)obj stringValue];
    CFRelease(v);
    return s;
}

static NSArray *axKids(AXUIElementRef el) {
    CFTypeRef k = NULL;
    if (AXUIElementCopyAttributeValue(el, kAXChildrenAttribute, &k) != kAXErrorSuccess || !k) return @[];
    NSArray *a = [(__bridge NSArray *)k copy];
    CFRelease(k);
    return a;
}

static NSString *axDomClass(AXUIElementRef el) {
    CFTypeRef v = NULL;
    if (AXUIElementCopyAttributeValue(el, CFSTR("AXDOMClassList"), &v) != kAXErrorSuccess || !v) return nil;
    NSString *s = nil;
    if ([(__bridge id)v isKindOfClass:[NSArray class]]) {
        s = [(__bridge NSArray *)v componentsJoinedByString:@" "];
    }
    CFRelease(v);
    return s;
}

// Depth-first search for the first element whose attribute equals `needle`.
static AXUIElementRef axFind(AXUIElementRef root, CFStringRef attr, NSString *needle, int maxDepth) {
    if (maxDepth < 0) return NULL;
    NSString *v = axStr(root, attr);
    if (v && [v isEqualToString:needle]) return (AXUIElementRef)CFRetain(root);
    NSArray *kids = axKids(root);
    for (id kid in kids) {
        AXUIElementRef hit = axFind((__bridge AXUIElementRef)kid, attr, needle, maxDepth - 1);
        if (hit) return hit;
    }
    return NULL;
}

static NSArray *axFindAll(AXUIElementRef root, CFStringRef attr, NSString *needle, int maxDepth) {
    NSMutableArray *out = [NSMutableArray array];
    if (maxDepth < 0) return out;
    NSString *v = axStr(root, attr);
    if (v && [v isEqualToString:needle]) [out addObject:(__bridge id)root];
    for (id kid in axKids(root)) {
        [out addObjectsFromArray:axFindAll((__bridge AXUIElementRef)kid, attr, needle, maxDepth - 1)];
    }
    return out;
}

#pragma mark - Track extraction

static NSDictionary *readTrack(void) {
    NSMutableDictionary *out = [NSMutableDictionary dictionary];
    out[@"source"] = @"accessibility";
    out[@"player"] = @"NetEase Music";

    NSArray *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:kBundle];
    if (apps.count == 0) {
        out[@"state"] = @"player-not-running";
        return out;
    }
    AXUIElementRef app = AXUIElementCreateApplication([[apps firstObject] processIdentifier]);
    AXUIElementSetMessagingTimeout(app, 3.0);
    out[@"pid"] = @([[apps firstObject] processIdentifier]);

    CFTypeRef wins = NULL;
    if (AXUIElementCopyAttributeValue(app, kAXWindowsAttribute, &wins) != kAXErrorSuccess || !wins) {
        out[@"state"] = @"no-window";
        CFRelease(app);
        return out;
    }

    // The playbar lives in the AXLandmarkContentInfo container at the bottom of the window.
    AXUIElementRef bar = NULL;
    CFArrayRef wa = (CFArrayRef)wins;
    for (CFIndex i = 0; i < CFArrayGetCount(wa) && !bar; i++) {
        bar = axFind((AXUIElementRef)CFArrayGetValueAtIndex(wa, i),
                     kAXSubroleAttribute, @"AXLandmarkContentInfo", 12);
    }
    if (!bar) {
        out[@"state"] = @"no-playbar";
        CFRelease(wins);
        CFRelease(app);
        return out;
    }

    // Title / artist: inside the playbar the song text is a .cmd-text container with
    // "title - artist" split across a StaticText, a "-" separator and an AXLink.
    NSMutableArray<NSString *> *texts = [NSMutableArray array];
    NSMutableArray<NSString *> *links = [NSMutableArray array];
    NSMutableArray *queue = [NSMutableArray arrayWithObject:(__bridge id)bar];
    NSMutableSet *seen = [NSMutableSet set];
    int guard = 0;
    while (queue.count && guard++ < 400) {
        // Hold a +1 while the queue entry is dropped, otherwise the element can be
        // released by the array's own bookkeeping before we read its attributes.
        AXUIElementRef el = (AXUIElementRef)CFRetain((__bridge CFTypeRef)queue.firstObject);
        [queue removeObjectAtIndex:0];
        NSString *role = axStr(el, kAXRoleAttribute);
        if ([role isEqualToString:@"AXStaticText"]) {
            NSString *v = axStr(el, kAXValueAttribute);
            v = [v stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
            if (v.length && v.length < 200 && ![v isEqualToString:@"-"] && ![seen containsObject:v]) {
                [texts addObject:v];
                [seen addObject:v];
            }
        } else if ([role isEqualToString:@"AXLink"]) {
            NSString *t = axStr(el, kAXTitleAttribute);
            if (t.length && ![seen containsObject:t]) {
                [links addObject:t];
                [seen addObject:t];
            }
        }
        [queue addObjectsFromArray:axKids(el)];
        CFRelease(el);
    }

    // Time markers: mm:ss values. First = elapsed, second = duration.
    NSMutableArray<NSString *> *times = [NSMutableArray array];
    NSRegularExpression *re = [NSRegularExpression regularExpressionWithPattern:@"^\\d{1,2}:\\d{2}$" options:0 error:nil];
    for (NSString *t in texts) {
        if ([re numberOfMatchesInString:t options:0 range:NSMakeRange(0, t.length)]) [times addObject:t];
    }

    // Keep the longest text as the title (NetEase repeats it in both playbar wrappers).
    NSString *title = nil;
    for (NSString *t in texts) {
        if ([re numberOfMatchesInString:t options:0 range:NSMakeRange(0, t.length)]) continue;
        if (!title || t.length > title.length) title = t;
    }
    if (title) out[@"title"] = title;
    if (links.count) out[@"artist"] = links.firstObject;
    if (times.count > 0) out[@"elapsed"] = times[0];
    if (times.count > 1) out[@"duration"] = times[1];

    // Playback state: the transport button is titled pause while playing, play when stopped.
    BOOL paused = axFind(bar, kAXTitleAttribute, @"pause", 10) != NULL;
    BOOL playing = axFind(bar, kAXTitleAttribute, @"play", 10) != NULL;
    out[@"state"] = paused ? @"playing" : (playing ? @"paused" : @"unknown");

    // Cover art presence (not the bitmap) lets the caller know a track is loaded.
    out[@"domClasses"] = axDomClass(bar) ?: @"";

    CFRelease(bar);
    CFRelease(wins);
    CFRelease(app);
    return out;
}

static NSString *jsonLine(NSDictionary *d) {
    NSData *jd = [NSJSONSerialization dataWithJSONObject:d
                                                 options:NSJSONWritingSortedKeys
                                                   error:nil];
    return [[NSString alloc] initWithData:jd encoding:NSUTF8StringEncoding];
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        BOOL watch = (argc > 1 && strcmp(argv[1], "--watch") == 0);
        if (!AXIsProcessTrusted()) {
            printf("%s\n", [jsonLine(@{@"state": @"needs-accessibility",
                                        @"hint": @"System Settings > Privacy & Security > Accessibility"}) UTF8String]);
            return 2;
        }
        if (!watch) {
            printf("%s\n", [jsonLine(readTrack()) UTF8String]);
            return 0;
        }
        NSString *lastTitle = nil;
        for (int i = 0; i < 300; i++) {
            NSDictionary *t = readTrack();
            NSString *sig = [NSString stringWithFormat:@"%@|%@|%@",
                             t[@"title"] ?: @"", t[@"artist"] ?: @"", t[@"state"] ?: @""];
            if (![sig isEqualToString:lastTitle]) {
                NSMutableDictionary *m = [t mutableCopy];
                m[@"changed"] = lastTitle ? @YES : @NO;
                printf("%s\n", [jsonLine(m) UTF8String]);
                fflush(stdout);
                lastTitle = sig;
            }
            sleep(2);
        }
        return 0;
    }
}