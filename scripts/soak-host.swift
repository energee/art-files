// Disposable native WebKit host. Only generated fixtures are picker-accessible.
import Cocoa
import WebKit
import Darwin

// XNU's libproc ABI (private flavors, not an installed-app dependency):
// https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/proc_info_private.h
// PROC_PIDCOALITIONINFO is explicitly permitted without same-user privilege in
// proc_info.c, unlike launchctl's per-PID bootstrap-domain inspection.
struct SoakCoalitionInfo {
    var resource: UInt64 = 0
    var jetsam: UInt64 = 0
    var reserved1: UInt64 = 0
    var reserved2: UInt64 = 0
    var reserved3: UInt64 = 0
}
struct SoakUniqueInfo {
    var uuid1: UInt64 = 0
    var uuid2: UInt64 = 0
    var uniqueID: UInt64 = 0
    var parentUniqueID: UInt64 = 0
    var version: Int32 = 0
    var parentVersion: Int32 = 0
    var reserved1: UInt64 = 0
    var reserved2: UInt64 = 0
}
func processIdentity(_ pid: pid_t) -> [String: Any] {
    var result: [String: Any] = ["pid": Int(pid)]
    var errors: [String] = []
    var bsd = proc_bsdinfo()
    if proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &bsd, Int32(MemoryLayout.size(ofValue: bsd))) == MemoryLayout.size(ofValue: bsd) {
        result["startSeconds"] = bsd.pbi_start_tvsec
        result["identity"] = "birth:\(bsd.pbi_start_tvsec):\(bsd.pbi_start_tvusec)"
        result["birthSource"] = "proc-pidinfo"
    } else {
        errors.append("proc_pidinfo(PROC_PIDTBSDINFO): \(String(cString: strerror(errno))) (\(errno))")
        // Unlike the full libproc BSD flavor, ps's KERN_PROC_PID interface
        // exposes birth time across UIDs. Keep the denial, and still require
        // a matching executable, birth second and stable native identity.
        var mib = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.size
        let status = sysctl(&mib, UInt32(mib.count), &info, &size, nil, 0)
        let birth = info.kp_proc.p_un.__p_starttime
        if status == 0 && size == MemoryLayout<kinfo_proc>.size &&
           info.kp_proc.p_pid == pid && birth.tv_sec > 0 {
            result["startSeconds"] = UInt64(birth.tv_sec)
            result["identity"] = "birth:\(birth.tv_sec):\(birth.tv_usec)"
            result["birthSource"] = "sysctl-kern-proc-pid"
        } else {
            errors.append("sysctl(KERN_PROC_PID): status \(status), \(String(cString: strerror(errno))) (\(errno)); returned \(size)/\(MemoryLayout<kinfo_proc>.size), PID \(info.kp_proc.p_pid)")
        }
    }
    var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
    if proc_pidpath(pid, &path, UInt32(path.count)) > 0 {
        // Match Node's realpath(3). Foundation rewrites /private/var to /var,
        // making the isolated host look like a different executable.
        if let resolved = realpath(path, nil) {
            defer { free(resolved) }
            result["executable"] = String(cString: resolved)
        } else {
            errors.append("realpath: \(String(cString: strerror(errno))) (\(errno))")
            result["executable"] = String(cString: path)
        }
    } else {
        errors.append("proc_pidpath: \(String(cString: strerror(errno))) (\(errno))")
    }
    var unique = SoakUniqueInfo()
    if proc_pidinfo(pid, 17, 0, &unique, Int32(MemoryLayout<SoakUniqueInfo>.size)) == MemoryLayout<SoakUniqueInfo>.size {
        result["identity"] = "unique:\(unique.uniqueID):\(unique.version)"
    } else {
        errors.append("proc_pidinfo(PROC_PIDUNIQIDENTIFIERINFO): \(String(cString: strerror(errno))) (\(errno)); using birth identity if available")
    }
    result["errors"] = errors
    return result
}
if CommandLine.arguments.dropFirst().first == "--attribution" {
    // Read-only batch mode exits before NSApplication is created. One helper
    // invocation per memory sample, not one launchctl subprocess per WebKit PID.
    var records: [[String: Any]] = []
    for argument in CommandLine.arguments.dropFirst(2) {
        guard let pid = pid_t(argument), pid > 0 else { continue }
        var record = processIdentity(pid)
        var info = SoakCoalitionInfo()
        let count = proc_pidinfo(pid, 20, 0, &info, Int32(MemoryLayout<SoakCoalitionInfo>.size))
        if count == MemoryLayout<SoakCoalitionInfo>.size && info.resource != 0 {
            record["coalitionId"] = String(info.resource)
        } else {
            var errors = record["errors"] as! [String]
            errors.append("proc_pidinfo(PROC_PIDCOALITIONINFO): \(String(cString: strerror(errno))) (\(errno)); returned \(count)/\(MemoryLayout<SoakCoalitionInfo>.size), resource ID \(info.resource)")
            record["errors"] = errors
        }
        let after = processIdentity(pid)
        if record["identity"] as? String == nil ||
           record["identity"] as? String != after["identity"] as? String ||
           record["executable"] as? String != after["executable"] as? String ||
           record["startSeconds"] as? UInt64 == nil ||
           record["startSeconds"] as? UInt64 != after["startSeconds"] as? UInt64 {
            record.removeValue(forKey: "identity")
            record.removeValue(forKey: "coalitionId")
            var errors = record["errors"] as! [String]
            errors.append("Process identity changed or became unavailable during native attribution")
            record["errors"] = errors
        }
        records.append(record)
    }
    let data = try JSONSerialization.data(withJSONObject: records)
    print(String(data: data, encoding: .utf8)!)
    exit(0)
}

// Separate non-GUI process: a blocked AppKit thread or renderer cannot stop
// clock sampling. Neither clock is affected by wall-clock/NTP adjustments.
var timebase = mach_timebase_info_data_t()
mach_timebase_info(&timebase)
let clockLock = NSLock()
var previousActiveMs: Double?
var previousDisplayAsleep = false
var displayOffActiveMs = 0.0
var displaySleeps = 0.0
func nativeClock() -> [String: Double] {
    clockLock.lock()
    defer { clockLock.unlock() }
    let asleep = CGDisplayIsAsleep(CGMainDisplayID()) != 0
    let milliseconds = Double(timebase.numer) / Double(timebase.denom) / 1_000_000
    let before = mach_absolute_time()
    let continuous = mach_continuous_time()
    let after = mach_absolute_time()
    let activeMs = (Double(before) + Double(after)) * 0.5 * milliseconds
    // Count only awake time with a confirmed sleeping display. Using both
    // interval endpoints conservatively excludes the short transition edges.
    // System suspension is absent from mach_absolute_time, so cannot overlap.
    if let previous = previousActiveMs, previousDisplayAsleep || asleep {
        displayOffActiveMs += activeMs - previous
    }
    if asleep && !previousDisplayAsleep { displaySleeps += 1 }
    previousActiveMs = activeMs
    previousDisplayAsleep = asleep
    return ["activeMs": activeMs, "continuousMs": Double(continuous) * milliseconds,
            "uncertaintyMs": Double(after - before) * milliseconds,
            "displayAsleep": asleep ? 1 : 0, "displayOffActiveMs": displayOffActiveMs,
            "displaySleeps": displaySleeps]
}
if CommandLine.arguments.dropFirst().first == "--clock" {
    // Independent of both AppKit and the renderer. Sampling continues between
    // requests, including display-only sleep when the system stays awake.
    let sampler = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
    sampler.schedule(deadline: .now(), repeating: .milliseconds(20))
    sampler.setEventHandler { _ = nativeClock() }
    sampler.resume()
    while readLine() != nil {
        let data = try JSONSerialization.data(withJSONObject: nativeClock())
        print(String(data: data, encoding: .utf8)!)
        fflush(stdout)
    }
    sampler.cancel()
    exit(0)
}

let root = URL(fileURLWithPath: CommandLine.arguments[1])
let origin = CommandLine.arguments[2]
let ownerPID = pid_t(CommandLine.arguments[3])!
let app = NSApplication.shared
// .prohibited is for processes that do not own windows. A background
// accessory can receive real occlusion changes without a Dock icon or focus.
app.setActivationPolicy(.accessory)

final class SoakHost: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    var web: WKWebView!
    var window: NSWindow!
    var timer: Timer!
    var busy = false
    var currentCommand: [String: Any]?
    var history: [[String: Any]] = []
    var diagnostics = Set<String>()
    var failureCaptures = 0
    var picker: URL?
    var downloadNumber = 0
    private var movingForVisibility = false
    var destinations: [ObjectIdentifier: URL] = [:]

    func writeJSON(_ value: Any, _ name: String) throws {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]).write(to: root.appendingPathComponent(name), options: .atomic)
    }

    func log(_ event: String, _ details: [String: Any] = [:]) {
        var record = details
        record["event"] = event
        record["time"] = ISO8601DateFormatter().string(from: Date())
        record["nativeTimeMs"] = Date().timeIntervalSince1970 * 1000
        record["clock"] = nativeClock()
        history.append(record)
        if history.count > 160 { history.removeFirst(history.count - 160) }
        if let data = try? JSONSerialization.data(withJSONObject: record), let text = String(data: data, encoding: .utf8) {
            print(text); fflush(stdout)
        }
    }

    func nativeState() -> [String: Any] {
        ["pid": ProcessInfo.processInfo.processIdentifier, "busy": busy,
         "command": currentCommand ?? [:], "windowVisible": window.isVisible,
         "windowKey": window.isKeyWindow, "windowMain": window.isMainWindow,
         "appActive": app.isActive, "appHidden": app.isHidden,
         "windowOccluded": !window.occlusionState.contains(.visible),
         "displayAsleep": CGDisplayIsAsleep(CGMainDisplayID()) != 0,
         "windowFrame": NSStringFromRect(window.frame), "webFrame": NSStringFromRect(web.frame),
         "url": web.url?.absoluteString ?? "", "loading": web.isLoading, "history": history]
    }

    // Independent of the command gate and its JS callback. A wedged renderer must
    // not consume another full operation timeout or prevent native evidence.
    func captureDiagnostics(_ id: String) {
        guard id == URL(fileURLWithPath: id).lastPathComponent, !diagnostics.contains(id) else { return }
        diagnostics.insert(id)
        var pending = Set(["page", "screenshot"])
        var status: [String: Any] = ["startedAt": ISO8601DateFormatter().string(from: Date())]
        do { try writeJSON(nativeState(), "\(id)-native.json") }
        catch { log("diagnostic_write_failed", ["error": error.localizedDescription]) }
        func finish(_ kind: String, _ result: String) {
            guard pending.remove(kind) != nil else { return }
            status[kind] = result
            if pending.isEmpty {
                status["finishedAt"] = ISO8601DateFormatter().string(from: Date())
                do { try self.writeJSON(status, "\(id)-diagnostic.json") }
                catch { self.log("diagnostic_write_failed", ["error": error.localizedDescription]) }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
            for kind in Array(pending) { finish(kind, "timeout after 4 seconds") }
        }
        web.callAsyncJavaScript("return JSON.parse(JSON.stringify(window.__captivaSoak?.snapshot(true) ?? {unavailable:'Observer not installed',readyState:document.readyState}))", arguments: [:], in: nil, in: .page) { result in
            guard pending.contains("page") else { return }
            switch result {
            case .success(let value):
                do { try self.writeJSON(value ?? NSNull(), "\(id)-page.json"); finish("page", "captured") }
                catch { finish("page", error.localizedDescription) }
            case .failure(let error): finish("page", error.localizedDescription)
            }
        }
        web.takeSnapshot(with: nil) { image, error in
            guard pending.contains("screenshot") else { return }
            guard let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
                  let png = bitmap.representation(using: .png, properties: [:]) else {
                finish("screenshot", error?.localizedDescription ?? "Snapshot unavailable"); return
            }
            do { try png.write(to: root.appendingPathComponent("\(id).png"), options: .atomic); finish("screenshot", "captured") }
            catch { finish("screenshot", error.localizedDescription) }
        }
    }

    // A menu, Dock or a newly connected display can cover the single point
    // mid-command. Try the other corners once, below every application. A
    // fully covered desktop still reaches the normal visibility deadline.
    private func seekUncoveredCorner() {
        guard !movingForVisibility, window.isVisible, !window.occlusionState.contains(.visible) else { return }
        movingForVisibility = true
        let corners = NSScreen.screens.flatMap { screen -> [NSPoint] in
            let r = screen.frame
            return [NSPoint(x: r.maxX - 1, y: r.minY), NSPoint(x: r.minX, y: r.minY),
                    NSPoint(x: r.maxX - 1, y: r.maxY - 1), NSPoint(x: r.minX, y: r.maxY - 1)]
        }.filter { $0 != window.frame.origin }
        func tryCorner(_ index: Int) {
            guard window.isVisible, !window.occlusionState.contains(.visible),
                  CGDisplayIsAsleep(CGMainDisplayID()) == 0, index < corners.count else {
                movingForVisibility = false
                return
            }
            window.setFrameOrigin(corners[index])
            log("visibility_reposition", ["windowFrame": NSStringFromRect(window.frame), "level": window.level.rawValue])
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { tryCorner(index + 1) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { tryCorner(0) }
    }

    // A show is a visibility transition for WebKit, never a request to raise
    // the monitor over the operator's windows, even after a Space change.
    func showBehindApplications(_ event: String) -> [String: Any] {
        // Reassert native visibility without activating or raising the host.
        window.orderOut(nil)
        window.orderBack(nil)
        let state: [String: Any] = [
            "visible": window.isVisible, "occluded": !window.occlusionState.contains(.visible),
            "displayAsleep": CGDisplayIsAsleep(CGMainDisplayID()) != 0,
            "appActive": app.isActive, "windowKey": window.isKeyWindow,
            "level": window.level.rawValue, "windowFrame": NSStringFromRect(window.frame),
            "webFrame": NSStringFromRect(web.frame)
        ]
        log(event, state)
        return state
    }

    func start() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name: "soak")
        // Read-only instrumentation: no app state/API/handler replacements. The
        // ring and sampled observer records stay bounded even during a loop.
        config.userContentController.addUserScript(WKUserScript(source: #"""
        (() => {
          const history = [], counts = {}, limit = 240, canvasIds = new WeakMap();
          let nextCanvasId = 0;
          const canvasIdentity = canvas => {
            if (!canvasIds.has(canvas)) canvasIds.set(canvas, ++nextCanvasId);
            return canvasIds.get(canvas);
          };
          const describe = e => e instanceof Element ? {
            tag:e.tagName, id:e.id, role:e.getAttribute('role'), slot:e.getAttribute('data-slot'),
            text:(e.textContent ?? '').slice(0,240), value:e.value ?? null,
            state:e.getAttribute('data-state'), open:e.hasAttribute('data-open'), closed:e.hasAttribute('data-closed'),
            startingStyle:e.hasAttribute('data-starting-style'), endingStyle:e.hasAttribute('data-ending-style'),
            disabled:e.matches(':disabled,[aria-disabled="true"],[data-disabled]:not([data-disabled="false"])'),
            hidden:e.hidden, inert:e.inert, ariaHidden:e.getAttribute('aria-hidden'),
            rect:((r)=>({x:r.x,y:r.y,width:r.width,height:r.height}))(e.getBoundingClientRect())
          } : null;
          const visible = e => {
            if (!e || !e.isConnected || e.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
            const r=e.getBoundingClientRect(), s=getComputedStyle(e);
            return r.width>0 && r.height>0 && r.right>0 && r.bottom>0 && r.left<innerWidth && r.top<innerHeight && s.display!=='none' && s.visibility!=='hidden' && Number(s.opacity)>0;
          };
          // An open-but-invisible popup is not a successful close. Closing
          // animation nodes are closed semantically even while still visible.
          const open = e => e.isConnected && !e.hasAttribute('data-closed') && e.getAttribute('data-state')!=='closed' && (e.hasAttribute('data-open') || visible(e));
          const palette = () => [...document.querySelectorAll('[role="dialog"]')].filter(e=>open(e)&&visible(e)&&e.querySelector('[cmdk-input]')).at(-1);
          const record = (event, details={}) => {
            counts[event]=(counts[event]??0)+1;
            history.push({time:Date.now(),performanceMs:performance.now(),event,...details});
            if(history.length>limit)history.shift();
          };
          const motion = e => {
            const s=getComputedStyle(e);
            return {display:s.display,visibility:s.visibility,opacity:s.opacity,pointerEvents:s.pointerEvents,
              animationName:s.animationName,animationDuration:s.animationDuration,animationPlayState:s.animationPlayState,
              transitionProperty:s.transitionProperty,transitionDuration:s.transitionDuration,transform:s.transform};
          };
          const snapshot = (full=false) => ({
            time:Date.now(),readyState:document.readyState,hidden:document.hidden,visibility:document.visibilityState,
            hasFocus:document.hasFocus(),focus:describe(document.activeElement),
            viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio,visual:visualViewport&&{width:visualViewport.width,height:visualViewport.height,scale:visualViewport.scale}},
            reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
            tabs:[...document.querySelectorAll('[role="tab"]')].map(e=>({...describe(e),selected:e.getAttribute('aria-selected')})),
            pressed:[...document.querySelectorAll('[aria-pressed="true"]')].filter(visible).map(describe),
            dialogs:[...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].slice(-12).map(e=>({
              ...describe(e),visible:visible(e),active:open(e),motion:motion(e),
              input:describe(e.querySelector('[cmdk-input]')),
              items:[...e.querySelectorAll('[cmdk-item]')].slice(0,100).map(i=>({...describe(i),value:i.getAttribute('data-value'),visible:visible(i),selected:i.getAttribute('aria-selected')}))
            })),
            canvases:[...document.querySelectorAll('canvas')].slice(0,24).map(e=>({...describe(e),canvas:canvasIdentity(e),width:e.width,height:e.height,visible:visible(e),frame:e.dataset.previewFrame,paintState:e.dataset.previewState})),
            animations:document.getAnimations().slice(0,40).map(a=>({playState:a.playState,currentTime:a.currentTime,playbackRate:a.playbackRate,target:describe(a.effect?.target),timing:a.effect?.getComputedTiming()})),
            alerts:[...document.querySelectorAll('[role="alert"]')].filter(visible).map(e=>e.textContent),
            observerCounts:{...counts},history:full?history.slice():history.slice(-12),
            ...(full?{text:(document.body?.innerText??'').slice(0,48000)}:{})
          });
          const stage=(event,details={})=>{
            record(event,details);
            window.webkit.messageHandlers.soak.postMessage({event,command:window.__captivaSoak.command,timeMs:Date.now(),performanceMs:performance.now(),hidden:document.hidden,...details});
          };
          window.__captivaSoak={visible,open,palette,describe,record,snapshot,canvasIdentity,stage};
          const report=(event,error='')=>{record(event,{error});window.webkit.messageHandlers.soak.postMessage({event,error,state:snapshot()})};
          window.addEventListener('error',e=>report('page_error',e instanceof ErrorEvent?e.message:`Resource failed: ${e.target?.src??e.target?.href??e.type}`),true);
          window.addEventListener('unhandledrejection',e=>report('unhandled_rejection',String(e.reason)));
          for(const event of ['webglcontextlost','webglcontextrestored','contextlost','contextrestored'])
            document.addEventListener(event,e=>report(event,JSON.stringify(describe(e.target))),true);
          for(const event of ['focusin','focusout','visibilitychange','transitionrun','transitionend','transitioncancel','animationstart','animationend','animationcancel'])
            document.addEventListener(event,e=>record(event,{target:describe(e.target),property:e.propertyName,animation:e.animationName,hidden:document.hidden}),true);
          document.addEventListener('visibilitychange',()=>window.webkit.messageHandlers.soak.postMessage({
            event:'page_visibility',hidden:document.hidden,visibility:document.visibilityState,focus:describe(document.activeElement)
          }));
          window.addEventListener('resize',()=>record('window_resize',{width:innerWidth,height:innerHeight}));
          const resize=new ResizeObserver(entries=>record('resize_observer',{entries:entries.slice(0,12).map(e=>({target:describe(e.target),width:e.contentRect.width,height:e.contentRect.height}))}));
          const observed=new WeakSet();
          const observedSelector='body,canvas,[role="dialog"],[data-slot="label-sheet"],[data-slot="preview-pane"]';
          const observe=node=>{
            const targets=[...(node.matches?.(observedSelector)?[node]:[]),...node.querySelectorAll(observedSelector)];
            for(const e of targets)if(!observed.has(e)){observed.add(e);resize.observe(e)}
          };
          let lastMutation=0;
          const mutations=new MutationObserver(entries=>{
            counts.mutations=(counts.mutations??0)+entries.length;
            for(const entry of entries)if(entry.type==='childList')
              for(const node of entry.addedNodes)if(node instanceof Element)observe(node);
            if(performance.now()-lastMutation<100)return;
            lastMutation=performance.now();
            record('mutation_observer',{entries:entries.slice(-12).map(e=>({type:e.type,attribute:e.attributeName,target:describe(e.target)}))});
          });
          document.addEventListener('DOMContentLoaded',()=>{
            observe(document);mutations.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-open','data-closed','data-state','data-starting-style','data-ending-style','aria-selected','aria-pressed','hidden','inert','width','height','style']});
            record('observer_ready');
          },{once:true});
        })();
        """#, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1440, height: 1000), configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        // Constrain the actual window, not its position. AppKit can pull a
        // titled offscreen window back onto the desktop. Keep the full WebKit
        // viewport inside a one-point clip for snapshots and canvas checks.
        // The menu bar can occlude the full top row, including the notch.
        // Use the lower corner beyond the centered Dock. A truly covered
        // desktop still fails both native and WebKit visibility checks.
        let screen = NSScreen.main!.frame
        let frame = NSRect(x: screen.minX, y: screen.minY, width: 1, height: 1)
        window = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.level = NSWindow.Level(rawValue: NSWindow.Level.normal.rawValue - 1)
        window.hasShadow = false
        window.ignoresMouseEvents = true
        window.collectionBehavior = [.stationary, .ignoresCycle, .canJoinAllSpaces, .fullScreenAuxiliary]
        window.contentView!.addSubview(web)
        NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main) { _ in
            let asleep = CGDisplayIsAsleep(CGMainDisplayID()) != 0
            self.log("window_occlusion", ["visible": self.window.isVisible, "occluded": !self.window.occlusionState.contains(.visible),
                                          "displayAsleep": asleep])
            if asleep { self.log("display_asleep", ["error": "Cannot verify native visibility while the main display is asleep"]) }
            else { self.seekUncoveredCorner() }
        }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { _ in
            self.log("system_will_sleep")
        }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { _ in
            self.log("system_did_wake")
            self.seekUncoveredCorner()
        }
        _ = showBehindApplications("window_created")
        if CGDisplayIsAsleep(CGMainDisplayID()) != 0 {
            log("display_asleep", ["error": "Cannot verify native visibility while the main display is asleep"])
        }
        web.load(URLRequest(url: URL(string: origin)!))
        do { try writeJSON(["pid": ProcessInfo.processInfo.processIdentifier], "host-ready.json") }
        catch { log("response_failed", ["error": error.localizedDescription]); app.terminate(nil) }
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in self.poll() }
        log("host_started", ["pid": ProcessInfo.processInfo.processIdentifier])
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard var body = message.body as? [String: Any], let event = body.removeValue(forKey: "event") as? String else { return }
        log(event, body)
        if let command = body["command"] as? String, command == currentCommand?["id"] as? String {
            currentCommand?["stage"] = event
            currentCommand?["stageAt"] = body["timeMs"]
        }
        if ["page_error", "unhandled_rejection"].contains(event), failureCaptures < 3 {
            failureCaptures += 1
            captureDiagnostics("native-failure-\(failureCaptures)")
        }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        log("web_content_terminated"); captureDiagnostics("web-content-terminated")
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        log("navigation_failed", ["error": error.localizedDescription]); captureDiagnostics("navigation-failed")
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        log("navigation_failed", ["error": error.localizedDescription]); captureDiagnostics("navigation-failed")
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        completionHandler(picker.map { [$0] }); picker = nil
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.shouldPerformDownload { decisionHandler(.download) }
        else if let url = navigationAction.request.url, url.absoluteString.hasPrefix(origin + "/") || url.absoluteString == origin || url.scheme == "blob" { decisionHandler(.allow) }
        else { log("external_navigation_blocked"); decisionHandler(.cancel) }
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        downloadNumber += 1
        let name = URL(fileURLWithPath: suggestedFilename).lastPathComponent
        let target = root.appendingPathComponent("exports/\(downloadNumber)-\(name)")
        destinations[ObjectIdentifier(download)] = target
        completionHandler(target)
    }
    func downloadDidFinish(_ download: WKDownload) {
        if let target = destinations.removeValue(forKey: ObjectIdentifier(download)) { log("download_finished", ["path": target.path]) }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        destinations.removeValue(forKey: ObjectIdentifier(download))
        log("download_failed", ["error": error.localizedDescription])
    }

    func poll() {
        // The runner owns the one usable-runtime deadline. A second native
        // deadline could drift at display transitions and exit before it.
        // Also clean up if that owner dies without writing stop.requested.
        if kill(ownerPID, 0) != 0 && errno == ESRCH {
            log("host_owner_exited"); app.terminate(nil); return
        }
        if FileManager.default.fileExists(atPath: root.appendingPathComponent("stop.requested").path) {
            log("host_stop_requested"); app.terminate(nil); return
        }
        let diagnosticInput = root.appendingPathComponent("diagnostic.json")
        if let data = try? Data(contentsOf: diagnosticInput) {
            do {
                try FileManager.default.removeItem(at: diagnosticInput)
                let request = try JSONSerialization.jsonObject(with: data) as! [String: String]
                if let id = request["id"] { captureDiagnostics(id) }
            } catch { log("diagnostic_request_failed", ["error": error.localizedDescription]) }
        }
        // Independent of the JS gate, so resume can release an already queued
        // callback without retrying or replaying any application operation.
        let displayAsleep = nativeClock()["displayAsleep"]! != 0
        let visibilityInput = root.appendingPathComponent("visibility.requested")
        if !displayAsleep && FileManager.default.fileExists(atPath: visibilityInput.path) {
            do {
                try FileManager.default.removeItem(at: visibilityInput)
                _ = showBehindApplications("window_restored_after_suspension")
            } catch { log("response_failed", ["error": error.localizedDescription]) }
        }
        let input = root.appendingPathComponent("command.json")
        // Leave the single command in place while the display is asleep.
        // Already-running callbacks remain busy and are never replayed.
        guard !displayAsleep, !busy, let data = try? Data(contentsOf: input) else { return }
        busy = true
        do {
            let command = try JSONSerialization.jsonObject(with: data) as! [String: String]
            try FileManager.default.removeItem(at: input)
            let id = command["id"]!
            let output = root.appendingPathComponent("result-\(id).json")
            currentCommand = ["id": id, "label": command["label"] ?? "", "action": command["action"] ?? "javascript", "fixture": command["fixture"] ?? "", "script": String((command["script"] ?? "").prefix(1500)), "startedAt": ISO8601DateFormatter().string(from: Date())]
            log("command_started", currentCommand!)
            let began = nativeClock()["activeMs"]!
            func respond(_ result: Any) {
                do { try JSONSerialization.data(withJSONObject: ["result": result], options: [.fragmentsAllowed]).write(to: output, options: .atomic) }
                catch { self.log("response_failed", ["error": error.localizedDescription]) }
                self.log("command_finished", ["id": id, "seconds": (nativeClock()["activeMs"]! - began) / 1000, "error": (result as? [String: Any])?["error"] ?? ""])
                self.currentCommand = nil
                self.busy = false
            }
            if let name = command["fixture"] {
                guard name == URL(fileURLWithPath: name).lastPathComponent else { respond(["error": "Invalid fixture name"]); return }
                picker = root.appendingPathComponent("fixtures/\(name)")
            }
            switch command["action"] {
            case "visibility":
                respond(["visible": window.isVisible, "occluded": !window.occlusionState.contains(.visible),
                         "displayAsleep": CGDisplayIsAsleep(CGMainDisplayID()) != 0])
            case "hide":
                window.orderOut(nil)
                log("window_hidden", ["visible": window.isVisible, "occluded": !window.occlusionState.contains(.visible)])
                respond(["visible": window.isVisible])
            case "show":
                respond(showBehindApplications("window_shown"))
            case "quit": respond(true); app.terminate(nil)
            case "snapshot":
                let name = command["screenshot"] ?? "preview.png"
                guard name == URL(fileURLWithPath: name).lastPathComponent else { respond(["error": "Invalid screenshot name"]); return }
                web.takeSnapshot(with: nil) { image, error in
                    guard let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
                          let png = bitmap.representation(using: .png, properties: [:]) else {
                        respond(["error": error?.localizedDescription ?? "Snapshot failed"]); return
                    }
                    do {
                        try png.write(to: root.appendingPathComponent(name), options: .atomic)
                        respond(["bytes": png.count])
                    } catch { respond(["error": error.localizedDescription]) }
                }
            default:
                let script = "if(window.__captivaSoak){window.__captivaSoak.command='\(id)';window.__captivaSoak.stage('javascript_entered',{label:\(String(data: try JSONSerialization.data(withJSONObject: command["label"] ?? "", options: [.fragmentsAllowed]), encoding: .utf8)!)});} const value=await (async()=>{\(command["script"] ?? "return null")})(); window.__captivaSoak?.stage('javascript_finished'); return value;"
                web.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
                    switch result {
                    case .success(let value): respond(value ?? NSNull())
                    case .failure(let error):
                        let nativeError = error as NSError
                        respond(["error": error.localizedDescription, "details": nativeError.userInfo.mapValues { String(describing: $0) }])
                    }
                }
            }
        } catch { log("command_failed", ["error": error.localizedDescription]); currentCommand = nil; busy = false }
    }
}
let host = SoakHost()
DispatchQueue.main.async { host.start() }
app.run()
