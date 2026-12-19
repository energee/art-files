#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface StudioHost : NSObject <WKScriptMessageHandler, WKNavigationDelegate>
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) WKWebView *webView;
@end

@implementation StudioHost
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    NSData *json = [NSJSONSerialization dataWithJSONObject:message.body options:0 error:nil];
    fwrite(json.bytes, 1, json.length, stdout);
    fputc('\n', stdout);
    fflush(stdout);
    exit([message.body[@"ok"] boolValue] ? 0 : 1);
}
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    fprintf(stderr, "%s\n", error.localizedDescription.UTF8String);
    exit(1);
}
- (void)webView:(WKWebView *)webView webContentProcessDidTerminate:(WKWebView *)view {
    fprintf(stderr, "Studio environment WebKit process terminated\n");
    exit(1);
}
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        StudioHost *host = [StudioHost new];
        WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
        configuration.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
        [configuration.userContentController addScriptMessageHandler:host name:@"result"];
        host.webView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 256, 256) configuration:configuration];
        host.webView.navigationDelegate = host;
        host.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 256, 256)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        host.window.title = @"Captiva studio environment bake";
        host.window.contentView = host.webView;
        [host.window orderFrontRegardless];
        [host.webView loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:[NSString stringWithUTF8String:argv[1]]]]];
        [NSApp run];
    }
    return 1;
}
