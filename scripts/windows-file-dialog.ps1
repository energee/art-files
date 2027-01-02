# Drive only the common file dialog owned by this installed Captiva process.
# No global keystrokes, clipboard access, application IPC or picker mocks.
param(
  [Parameter(Mandatory = $true)][int]$AppProcessId,
  [Parameter(Mandatory = $true)][string]$FilePath,
  [Parameter(Mandatory = $true)][ValidateSet('Open', 'Save')][string]$Mode
)
$ErrorActionPreference = 'Stop'
# Walking the desktop UI Automation tree can block inside a shell provider.
# Enumerate top-level windows, then only the selected dialog's native children.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class CaptivaPicker {
    private delegate bool Visit(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Visit visit, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr wParam, StringBuilder text, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);

    private static string ClassOf(IntPtr hwnd) {
        var name = new StringBuilder(128);
        GetClassName(hwnd, name, name.Capacity);
        return name.ToString();
    }

    public static bool Visible(IntPtr hwnd, uint owner) {
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        return pid == owner && IsWindowVisible(hwnd);
    }

    public static IntPtr Find(uint owner) {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
            if (!Visible(hwnd, owner) || ClassOf(hwnd) != "#32770") return true;
            found = hwnd;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    public static string Confirm(IntPtr dialog, uint owner, string file) {
        IntPtr edit = IntPtr.Zero, button = IntPtr.Zero;
        var controls = new List<string>();
        EnumChildWindows(dialog, delegate(IntPtr hwnd, IntPtr data) {
            if (!Visible(hwnd, owner)) return true;
            string type = ClassOf(hwnd);
            int id = GetDlgCtrlID(hwnd);
            if (type == "Edit" || type == "Button") controls.Add(type + ":" + id);
            // Filename in the common dialog's combo, never Search or Address.
            if (type == "Edit" && id == 1001 && IsWindowEnabled(hwnd)) edit = hwnd;
            if (type == "Button" && id == 1) button = hwnd;
            return true;
        }, IntPtr.Zero);
        if (edit == IntPtr.Zero || button == IntPtr.Zero) return "Waiting for filename and OK: " + string.Join(", ", controls);
        const uint WM_SETTEXT = 0x000C, WM_GETTEXT = 0x000D, BM_CLICK = 0x00F5, SMTO_ABORTIFHUNG = 2;
        IntPtr result;
        if (SendMessageTimeout(edit, WM_SETTEXT, IntPtr.Zero, new StringBuilder(file), SMTO_ABORTIFHUNG, 2000, out result) == IntPtr.Zero || result == IntPtr.Zero)
            throw new InvalidOperationException("Could not enter filename");
        var actual = new StringBuilder(file.Length + 2);
        if (SendMessageTimeout(edit, WM_GETTEXT, (IntPtr)actual.Capacity, actual, SMTO_ABORTIFHUNG, 2000, out result) == IntPtr.Zero || actual.ToString() != file)
            throw new InvalidOperationException("Filename readback did not match");
        if (!IsWindowEnabled(button)) return "Waiting for confirmation to be enabled";
        // Asynchronous: the native dialog runs its own validation on click.
        if (!Visible(button, owner) || !PostMessage(button, BM_CLICK, IntPtr.Zero, IntPtr.Zero))
            throw new InvalidOperationException("Could not click the confirmation button");
        return null;
    }
}
'@
$deadline = [DateTime]::UtcNow.AddSeconds(25)
$state = 'Waiting for a common file dialog'
while ([DateTime]::UtcNow -lt $deadline) {
  $dialog = [CaptivaPicker]::Find($AppProcessId)
  if ($dialog -ne [IntPtr]::Zero) {
    $state = [CaptivaPicker]::Confirm($dialog, $AppProcessId, $FilePath)
    if (!$state) {
      while ([CaptivaPicker]::Visible($dialog, $AppProcessId)) {
        if ([DateTime]::UtcNow -ge $deadline) { throw "$Mode dialog did not close after confirming '$FilePath'" }
        Start-Sleep -Milliseconds 100
      }
      exit 0
    }
  }
  Start-Sleep -Milliseconds 100
}
throw "$Mode dialog for process $AppProcessId did not become ready: $state"
