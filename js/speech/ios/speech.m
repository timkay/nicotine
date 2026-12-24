#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>
#import <UIKit/UIKit.h>
#include <math.h>

// All application state and event delivery stay on the main thread. Only the
// audio tap runs on an audio thread; it appends buffers directly to Apple's
// request and never enters JavaScript. The JavaScript adapter polls events.
@interface NicotineSpeech : NSObject
@property (nonatomic, strong) NSMutableArray<NSDictionary *> *events;
@property (nonatomic, strong) AVAudioEngine *engine;
@property (nonatomic, strong) SFSpeechRecognizer *recognizer;
@property (nonatomic, strong) SFSpeechAudioBufferRecognitionRequest *request;
@property (nonatomic, strong) SFSpeechRecognitionTask *task;
@property (nonatomic, strong) AVAudioPlayer *tone;
@property BOOL wanted;
@property BOOL tapped;
@property NSUInteger generation;
@end

@implementation NicotineSpeech
- (instancetype)init {
    if ((self = [super init])) _events = [NSMutableArray new];
    return self;
}
- (void)event:(NSString *)type text:(NSString *)text {
    if (self.events.count >= 64) [self.events removeObjectAtIndex:0];
    [self.events addObject:@{@"type":type, @"text":text ?: @""}];
}
- (NSString *)poll {
    NSData *data = [NSJSONSerialization dataWithJSONObject:self.events options:0 error:nil];
    [self.events removeAllObjects];
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}
- (void)stopAudio {
    self.generation++;
    [self.engine stop];
    if (self.tapped) [self.engine.inputNode removeTapOnBus:0];
    self.tapped = NO;
    [self.request endAudio];
    [self.task cancel];
    self.task = nil;
    self.request = nil;
    self.engine = nil;
    [self.tone stop];
    self.tone = nil;
    [[AVAudioSession sharedInstance] setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
}
- (void)stop {
    self.wanted = NO;
    [self stopAudio];
    [self.events removeAllObjects];
}
- (void)fail:(NSString *)message {
    [self stop];
    [self event:@"error" text:message];
}
- (void)listen {
    if (!self.wanted) return;
    if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive) {
        [self fail:@"Paused. Tap Start when you return."];
        return;
    }
    self.recognizer = [[SFSpeechRecognizer alloc] initWithLocale:[NSLocale localeWithLocaleIdentifier:@"en-US"]];
    self.recognizer.queue = [NSOperationQueue mainQueue];
    if (!self.recognizer.supportsOnDeviceRecognition) {
        [self fail:@"On-device English speech recognition is unavailable on this device. No audio was sent."];
        return;
    }
    NSError *error = nil;
    AVAudioSession *session = [AVAudioSession sharedInstance];
    if (![session setCategory:AVAudioSessionCategoryPlayAndRecord mode:AVAudioSessionModeMeasurement
                     options:AVAudioSessionCategoryOptionDefaultToSpeaker error:&error] ||
        ![session setActive:YES error:&error]) {
        [self fail:error.localizedDescription];
        return;
    }
    self.engine = [AVAudioEngine new];
    AVAudioInputNode *input = self.engine.inputNode;
    AVAudioFormat *format = [input outputFormatForBus:0];
    if (format.sampleRate <= 0 || format.channelCount == 0) {
        [self fail:@"No microphone input is available."];
        return;
    }
    SFSpeechAudioBufferRecognitionRequest *request = [SFSpeechAudioBufferRecognitionRequest new];
    request.requiresOnDeviceRecognition = YES;
    request.shouldReportPartialResults = YES;
    self.request = request;
    NSUInteger generation = self.generation;
    __weak NicotineSpeech *weakSelf = self;
    self.task = [self.recognizer recognitionTaskWithRequest:request resultHandler:^(SFSpeechRecognitionResult *result, NSError *failure) {
        NicotineSpeech *owner = weakSelf;
        if (!owner.wanted || owner.generation != generation) return;
        if (result) [owner event:result.isFinal ? @"final" : @"partial" text:result.bestTranscription.formattedString];
        if (failure) {
            [owner fail:failure.localizedDescription];
        } else if (result.isFinal) {
            [owner stopAudio];
            [owner listen];
        }
    }];
    [input installTapOnBus:0 bufferSize:1024 format:format block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
        (void)when;
        [request appendAudioPCMBuffer:buffer];
    }];
    self.tapped = YES;
    [self.engine prepare];
    if (![self.engine startAndReturnError:&error]) {
        [self fail:error.localizedDescription];
        return;
    }
    [self event:@"listening" text:@"Listening offline (English)."];
}
- (void)start {
    [self stop];
    self.wanted = YES;
    NSUInteger generation = self.generation;
    [self event:@"permission" text:@"Allow microphone and speech access to start listening."];
    [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!self.wanted || self.generation != generation) return;
            if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) {
                [self fail:@"Speech permission is required. Enable access in Settings, then tap Start."];
                return;
            }
            [[AVAudioSession sharedInstance] requestRecordPermission:^(BOOL granted) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!self.wanted || self.generation != generation) return;
                    if (granted) [self listen];
                    else [self fail:@"Microphone permission is required. Enable access in Settings, then tap Start."];
                });
            }];
        });
    }];
}
- (void)chime {
    if (!self.wanted || !self.engine.running) return;
    // A short generated PCM tone uses the public audio player, without relying
    // on undocumented system sound IDs or writing microphone audio to disk.
    const unsigned samples = 1200, rate = 8000;
    NSMutableData *wave = [NSMutableData data];
    [wave appendBytes:"RIFF" length:4];
    uint32_t size = 36 + samples * 2;
    [wave appendBytes:&size length:4];
    [wave appendBytes:"WAVEfmt " length:8];
    uint32_t formatSize = 16, byteRate = rate * 2;
    uint16_t pcm = 1, channels = 1, align = 2, bits = 16;
    [wave appendBytes:&formatSize length:4];
    [wave appendBytes:&pcm length:2];
    [wave appendBytes:&channels length:2];
    [wave appendBytes:&rate length:4];
    [wave appendBytes:&byteRate length:4];
    [wave appendBytes:&align length:2];
    [wave appendBytes:&bits length:2];
    [wave appendBytes:"data" length:4];
    size = samples * 2;
    [wave appendBytes:&size length:4];
    for (unsigned i = 0; i < samples; i++) {
        double envelope = sin(M_PI * i / samples);
        int16_t value = (int16_t)(4000 * envelope * sin(2 * M_PI * 880 * i / rate));
        [wave appendBytes:&value length:2];
    }
    self.tone = [[AVAudioPlayer alloc] initWithData:wave error:nil];
    [self.tone play];
}
@end
