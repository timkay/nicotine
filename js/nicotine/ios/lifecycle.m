// App-owned UIKit coordinator. Compile without ARC: block and class lifetime
// bookkeeping must observe the actual last native owner, including foreign threads.
#import <UIKit/UIKit.h>
#import <objc/runtime.h>
#import <objc/message.h>
#include <stdatomic.h>
#include <Block.h>
#include "embedded.h"
#include "bundle_signature.h"
#include "lifecycle.h"

typedef int (*Lifecycle)(int);
@interface NicotineIOSClass : NSObject {
@public
    Class type;
    IMP allocation;
    IMP destruction;
    _Atomic unsigned instances;
    NSArray *ancestors;
}
@end
@implementation NicotineIOSClass
- (void)dealloc { [ancestors release]; [super dealloc]; }
@end

@interface NicotineIOSBlock : NSObject {
@public
    void *pointer;
    _Atomic BOOL alive;
    BOOL released;
}
- (void *)block;
- (BOOL)isAlive;
- (void)releaseOwner;
@end
@implementation NicotineIOSBlock
- (void *)block { return pointer; }
- (BOOL)isAlive { return atomic_load(&alive); }
- (void)releaseOwner {
    if (!released) { released = YES; _Block_release(pointer); }
}
@end

@interface NicotineIOSScope : NSObject
@property(nonatomic, retain) NSMutableArray *classes;
@property(nonatomic, retain) NSMutableArray *blocks;
@property(nonatomic, retain) NSMutableArray *owners;
@property(nonatomic) BOOL retiring;
@property(nonatomic) BOOL cleanupFailed;
@property(nonatomic) NSTimeInterval retirementStarted;
@property(nonatomic, copy) NSString *reported;
@end
@implementation NicotineIOSScope
- (instancetype)init {
    if ((self = [super init])) {
        self.classes = [NSMutableArray array]; self.blocks = [NSMutableArray array];
        self.owners = [NSMutableArray array];
    }
    return self;
}
- (void)dealloc { [_classes release]; [_blocks release]; [_owners release]; [_reported release]; [super dealloc]; }
@end

static NSMutableDictionary *registeredClasses;
static char instanceOwner;
static NicotineIOSClass *classRecord(Class type) {
    @synchronized(registeredClasses) {
        for (Class current = type; current; current = class_getSuperclass(current)) {
            NicotineIOSClass *record = [registeredClasses objectForKey:[NSValue valueWithPointer:current]];
            if (record) return [[record retain] autorelease];
        }
    }
    return nil;
}
static id trackedAllocation(id type, SEL selector, NSZone *zone) {
    NicotineIOSClass *record;
    @synchronized(registeredClasses) {
        record = [[registeredClasses objectForKey:[NSValue valueWithPointer:type]] retain];
        if (!record) return nil;
        // Reserve lifetime before calling the allocator, not after it returns.
        // Class retirement holds this same lock while checking and removing it.
        atomic_fetch_add(&record->instances, 1);
        for (NicotineIOSClass *owner in record->ancestors) atomic_fetch_add(&owner->instances, 1);
    }
    id value = ((id (*)(id, SEL, NSZone *))record->allocation)(type, selector, zone);
    if (value) {
        objc_setAssociatedObject(value, &instanceOwner, record, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    } else {
        for (NicotineIOSClass *owner in record->ancestors) atomic_fetch_sub(&owner->instances, 1);
        atomic_fetch_sub(&record->instances, 1);
    }
    [record release];
    return value;
}
static void trackedDestruction(id value, SEL selector) {
    NicotineIOSClass *record = [objc_getAssociatedObject(value, &instanceOwner) retain];
    if (!record) abort(); // Every instance of a registered class must come through alloc.
    ((void (*)(id, SEL))record->destruction)(value, selector);
    // The superclass deallocator has returned. No method can still use value.
    for (NicotineIOSClass *owner in record->ancestors) atomic_fetch_sub(&owner->instances, 1);
    atomic_fetch_sub(&record->instances, 1);
    [record release];
}

struct NativeBlockDescriptor { unsigned long reserved, size; void (*copy)(void *, const void *); void (*dispose)(const void *); };
struct NativeBlock { void *isa; int flags, reserved; void *invoke; struct NativeBlockDescriptor *descriptor; NicotineIOSBlock *owner; };
extern void *_NSConcreteStackBlock[];
static void copyBlock(void *destination, const void *source) {
    struct NativeBlock *copy = destination;
    const struct NativeBlock *original = source;
    copy->owner = [original->owner retain];
    atomic_store(&copy->owner->alive, YES);
}
static void disposeBlock(const void *value) {
    NicotineIOSBlock *owner = ((const struct NativeBlock *)value)->owner;
    atomic_store(&owner->alive, NO);
    [owner release]; // Native-only bookkeeping, safe on a foreign release thread.
}
static struct NativeBlockDescriptor blockDescriptor = {0, sizeof(struct NativeBlock), copyBlock, disposeBlock};

@interface NicotineIOSHost : NSObject
@property(nonatomic, retain) UIWindowScene *scene;
@property(nonatomic, assign) UIWindow *window;
@property(nonatomic, copy) NSString *homeBundle;
@property(nonatomic, copy) NSString *homeIdentifier;
@property(nonatomic, copy) NSString *currentBundle;
@property(nonatomic, copy) NSString *lastError;
@property(nonatomic, copy) NSString *pending;
@property(nonatomic, retain) NicotineIOSScope *scope;
@property(nonatomic) Lifecycle lifecycle;
@property(nonatomic) BOOL starting;
@property(nonatomic) BOOL stopped;
+ (instancetype)sharedHost;
- (BOOL)openBundle:(NSString *)path;
- (void)attachLifecycle:(void *)callback;
- (void)registerOwner:(void *)callback;
- (BOOL)registerClass:(Class)type;
- (NicotineIOSBlock *)newBlockWithInvoke:(void *)invoke;
- (void)step;
- (NSString *)diagnostics;
- (void)wakeForRetirement;
@end

@implementation NicotineIOSHost
+ (instancetype)sharedHost {
    static NicotineIOSHost *host;
    if (!host) {
        host = [NicotineIOSHost new];
        registeredClasses = [NSMutableDictionary new];
        host.homeBundle = [[NSBundle mainBundle] pathForResource:@"app" ofType:@"nic"];
        host.homeIdentifier = [[NSBundle mainBundle] bundleIdentifier];
        host.pending = host.homeBundle;
    }
    return host;
}
- (void)attachLifecycle:(void *)callback { self.lifecycle = (Lifecycle)callback; }
- (void)registerOwner:(void *)callback {
    if (!self.scope || self.scope.retiring) [NSException raise:@"Nicotine lifecycle" format:@"No active app scope"];
    [self.scope.owners addObject:[NSValue valueWithPointer:callback]];
}
- (BOOL)registerClass:(Class)type {
    if (!self.scope || self.scope.retiring) return NO;
    Class parent = class_getSuperclass(type);
    NicotineIOSClass *record = [NicotineIOSClass new];
    record->type = type;
    NSMutableArray *ancestors = [NSMutableArray arrayWithObject:record];
    NicotineIOSClass *parentRecord = classRecord(parent);
    if (parentRecord && parentRecord->type != parent) { [record release]; return NO; }
    if (parentRecord) {
        [ancestors addObject:parentRecord];
        [ancestors addObjectsFromArray:parentRecord->ancestors];
        record->allocation = parentRecord->allocation;
        record->destruction = parentRecord->destruction;
    } else {
        record->allocation = class_getMethodImplementation(object_getClass(parent), @selector(allocWithZone:));
        record->destruction = class_getMethodImplementation(parent, sel_registerName("dealloc"));
    }
    // ancestors excludes self in retained storage to avoid a record retain cycle.
    record->ancestors = [[ancestors subarrayWithRange:NSMakeRange(1, ancestors.count - 1)] copy];
    if (!class_addMethod(object_getClass(type), @selector(allocWithZone:), (IMP)trackedAllocation, "@@:^{_NSZone=}") ||
        !class_addMethod(type, sel_registerName("dealloc"), (IMP)trackedDestruction, "v@:")) { [record release]; return NO; }
    @synchronized(registeredClasses) { [registeredClasses setObject:record forKey:[NSValue valueWithPointer:type]]; }
    [self.scope.classes addObject:record];
    [record release];
    return YES;
}
- (NicotineIOSBlock *)newBlockWithInvoke:(void *)invoke {
    if (!self.scope || self.scope.retiring) return nil;
    NicotineIOSBlock *owner = [NicotineIOSBlock new];
    struct NativeBlock block = {_NSConcreteStackBlock, 1 << 25, 0, invoke, &blockDescriptor, owner};
    owner->pointer = _Block_copy(&block);
    [self.scope.blocks addObject:owner];
    return owner;
}
- (BOOL)openBundle:(NSString *)path {
    if (self.pending || self.scope.retiring) { self.lastError = @"An application switch is already in progress."; return NO; }
    NSString *resolved = path.stringByStandardizingPath.stringByResolvingSymlinksInPath;
    NSString *downloads = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/Nicotine/downloads"].stringByResolvingSymlinksInPath;
    NSString *updates = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/Nicotine/updates"].stringByResolvingSymlinksInPath;
    if (![resolved isEqualToString:self.homeBundle.stringByResolvingSymlinksInPath] &&
        ![resolved hasPrefix:[downloads stringByAppendingString:@"/"]] &&
        ![resolved hasPrefix:[updates stringByAppendingString:@"/"]]) {
        self.lastError = @"Application bundle must be in Launcher's private download directory."; return NO;
    }
    NSData *bytes = [NSData dataWithContentsOfFile:resolved options:NSDataReadingMappedIfSafe error:nil];
    if (!bytes || bytes.length > 16 * 1024 * 1024 || !n_bundle_verify_image(bytes.bytes, bytes.length)) {
        self.lastError = @"Application bundle signature is invalid or the download is incomplete."; return NO;
    }
    self.lastError = nil;
    self.pending = resolved;
    CFRunLoopWakeUp(CFRunLoopGetMain());
    return YES;
}
- (BOOL)ownersReady {
    if (self.scope.cleanupFailed) return NO;
    BOOL ready = YES;
    for (NSValue *value in self.scope.owners) if (!((Lifecycle)value.pointerValue)(2)) ready = NO;
    for (NicotineIOSBlock *block in self.scope.blocks) if (block.isAlive) ready = NO;
    for (NicotineIOSClass *record in self.scope.classes) if (atomic_load(&record->instances)) ready = NO;
    return ready;
}
- (NSString *)diagnostics {
    NSMutableDictionary *instances = [NSMutableDictionary dictionary];
    unsigned blocks = 0;
    for (NicotineIOSClass *record in self.scope.classes) {
        unsigned count = atomic_load(&record->instances);
        if (count) [instances setObject:@(count) forKey:NSStringFromClass(record->type)];
    }
    for (NicotineIOSBlock *block in self.scope.blocks) if (block.isAlive) blocks++;
    NSDictionary *value = @{@"registeredClasses":@(registeredClasses.count),
        @"scopeClasses":@(self.scope.classes.count), @"instances":instances,
        @"liveBlocks":@(blocks), @"retiring":@(self.scope.retiring), @"cleanupFailed":@(self.scope.cleanupFailed)};
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:NSJSONWritingSortedKeys error:nil];
    return [[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] autorelease];
}
- (void)reportRetirement {
    if (NSDate.timeIntervalSinceReferenceDate - self.scope.retirementStarted < 5) return;
    NSString *details = self.diagnostics;
    if (![details isEqualToString:self.scope.reported]) {
        self.scope.reported = details;
        self.lastError = [@"Application cleanup has not finished; its context remains alive. " stringByAppendingString:details];
        NSLog(@"%@", self.lastError);
    }
}
- (void)wakeForRetirement {
    // Only a pending teardown needs another turn without an outside event.
    // A stalled teardown stops creating wakeups after diagnostics are reported.
    if (NSDate.timeIntervalSinceReferenceDate - self.scope.retirementStarted >= 5) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        CFRunLoopWakeUp(CFRunLoopGetMain());
    });
}
- (BOOL)retireClasses {
    NSArray *records = [[self.scope.classes copy] autorelease];
    for (NicotineIOSClass *record in [records reverseObjectEnumerator]) {
      @synchronized(registeredClasses) {
        if (atomic_load(&record->instances)) return NO;
        int count = objc_getClassList(NULL, 0);
        Class *all = calloc((size_t)count, sizeof(Class));
        int actual = objc_getClassList(all, count);
        BOOL child = NO;
        for (int i = 0; i < MIN(count, actual); i++) if (class_getSuperclass(all[i]) == record->type) child = YES;
        free(all);
        if (child) { self.lastError = @"Application cleanup is waiting for a surviving Objective-C subclass."; return NO; }
        [registeredClasses removeObjectForKey:[NSValue valueWithPointer:record->type]];
        objc_disposeClassPair(record->type);
        record->type = Nil;
        [self.scope.classes removeObject:record];
      }
    }
    [self.scope.classes removeAllObjects];
    return YES;
}
- (void)step {
    if (!self.scene || n_runtime_busy() || self.starting || self.stopped) return;
    @autoreleasepool {
        if (self.pending && self.scope && !self.scope.retiring) {
            self.scope.retiring = YES;
            self.scope.retirementStarted = NSDate.timeIntervalSinceReferenceDate;
            self.window = nil;
            if (self.lifecycle && !self.lifecycle(4)) self.scope.cleanupFailed = YES;
            for (NSValue *value in self.scope.owners) if (!((Lifecycle)value.pointerValue)(1)) self.scope.cleanupFailed = YES;
            for (NicotineIOSBlock *block in self.scope.blocks) [block releaseOwner];
            [self wakeForRetirement];
            return; // Let UIKit's autorelease/event ownership drain before observing counts.
        }
        if (self.scope.retiring) {
            n_runtime_jobs();
            if (![self ownersReady] || n_runtime_busy()) { [self reportRetirement]; [self wakeForRetirement]; return; }
            if (![self retireClasses]) { [self reportRetirement]; [self wakeForRetirement]; return; }
            self.lifecycle = NULL;
            [self.scope.owners removeAllObjects];
            if (n_runtime_stop()) return;
            self.scope = nil;
            self.window = nil;
        }
        if (self.pending && !self.scope) {
            NSString *path = [[self.pending copy] autorelease]; self.pending = nil;
            self.currentBundle = path;
            self.scope = [[[NicotineIOSScope alloc] init] autorelease];
            self.starting = YES;
            int status = n_runtime_load(path.fileSystemRepresentation);
            if (!status && self.lifecycle) status = self.lifecycle(1) ? 0 : 1;
            else if (!self.lifecycle && !self.pending) status = 1;
            self.starting = NO;
            if (status) {
                self.lastError = @"Application startup failed. See the runtime log for the actual error.";
                // Failed startup still owns its context until the same retirement path completes.
                self.pending = self.homeBundle;
                CFRunLoopWakeUp(CFRunLoopGetMain());
                if ([path isEqualToString:self.homeBundle]) {
                    self.scope.retiring = YES;
                    self.scope.retirementStarted = NSDate.timeIntervalSinceReferenceDate;
                    self.window = nil;
                    if (self.lifecycle && !self.lifecycle(4)) self.scope.cleanupFailed = YES;
                    for (NSValue *value in self.scope.owners) if (!((Lifecycle)value.pointerValue)(1)) self.scope.cleanupFailed = YES;
                    for (NicotineIOSBlock *block in self.scope.blocks) [block releaseOwner];
                    self.pending = nil;
                    [self wakeForRetirement];
                }
            }
        } else if (self.scope) {
            if (self.lifecycle) self.lifecycle(5);
            if (n_runtime_jobs() < 0) self.lastError = @"Application callback failed; see the runtime log.";
        }
    }
}
@end

@interface NicotineIOSSceneDelegate : NSObject <UIWindowSceneDelegate>
@end
@implementation NicotineIOSSceneDelegate
- (UIWindow *)window { return [NicotineIOSHost sharedHost].window; }
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    (void)session; (void)options;
    [NicotineIOSHost sharedHost].scene = (UIWindowScene *)scene;
    NicotineIOSHost *host = [NicotineIOSHost sharedHost];
    if (host.lifecycle && !host.scope.retiring) host.lifecycle(6);
}
- (void)sceneDidEnterBackground:(UIScene *)scene {
    NicotineIOSHost *host = [NicotineIOSHost sharedHost];
    if (host.scene != scene) return;
    if (host.lifecycle && !host.scope.retiring) host.lifecycle(2);
}
- (void)sceneWillEnterForeground:(UIScene *)scene {
    NicotineIOSHost *host = [NicotineIOSHost sharedHost];
    if (host.scene != scene) return;
    if (host.lifecycle && !host.scope.retiring) host.lifecycle(3);
}
- (void)sceneDidBecomeActive:(UIScene *)scene {
    NicotineIOSHost *host = [NicotineIOSHost sharedHost];
    if (host.scene != scene) return;
    if (host.lifecycle && !host.scope.retiring) host.lifecycle(3);
}
- (void)sceneDidDisconnect:(UIScene *)scene {
    NicotineIOSHost *host = [NicotineIOSHost sharedHost];
    if (host.scene != scene) return;
    if (host.lifecycle && !host.scope.retiring) host.lifecycle(2);
    host.scene = nil;
}
@end
@interface NicotineIOSApplicationDelegate : NSObject <UIApplicationDelegate>
@end
static void idleHost(CFRunLoopObserverRef observer, CFRunLoopActivity activity, void *context) {
    (void)observer; (void)activity; (void)context;
    [[NicotineIOSHost sharedHost] step];
}
@implementation NicotineIOSApplicationDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options {
    (void)application; (void)options;
    CFRunLoopObserverRef observer = CFRunLoopObserverCreate(NULL, kCFRunLoopBeforeWaiting, true, 0, idleHost, NULL);
    CFRunLoopAddObserver(CFRunLoopGetMain(), observer, kCFRunLoopCommonModes);
    CFRelease(observer);
    return YES;
}
- (UISceneConfiguration *)application:(UIApplication *)application configurationForConnectingSceneSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    (void)application; (void)options;
    UISceneConfiguration *configuration = [[[UISceneConfiguration alloc] initWithName:@"Nicotine" sessionRole:session.role] autorelease];
    configuration.delegateClass = [NicotineIOSSceneDelegate class];
    return configuration;
}
@end
int nicotine_ios_main(int argc, char **argv) {
    @autoreleasepool {
        [NicotineIOSHost sharedHost];
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([NicotineIOSApplicationDelegate class]));
    }
}
