# Check Electron's native hit test before sending a real click to the test window.
param([long]$HostHandle, [int]$OwnerId, [int]$X, [int]$Y, [int]$HostId=$OwnerId)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class TitlebarClick {
    public struct Point { public int X, Y; }
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr w, ref Point p);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr w, uint msg, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w, uint flags);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr w, uint msg, IntPtr wp,
        IntPtr lp, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr info);

    static void CheckTarget(IntPtr w, int owner, Point p) {
        int pid;
        IntPtr target = WindowFromPoint(p);
        GetWindowThreadProcessId(target, out pid);
        if (pid != owner || GetAncestor(target, 2) != w)
            throw new Exception("Target is not the foreground test window, pid match = " + (pid==owner) + ", foreground = " + (GetForegroundWindow()==w) + ", root match = " + (GetAncestor(target,2)==w));
    }

    public static void Click(IntPtr w, int owner, int x, int y, int hostId) {
        int actual;
        GetWindowThreadProcessId(w, out actual);
        if (hostId!=actual) throw new Exception("Unexpected test host");
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        Point p = new Point { X=x, Y=y };
        if (!ClientToScreen(w, ref p)) throw new Exception("Missing window");
        CheckTarget(w, owner, p);
        IntPtr hit;
        if (SendMessageTimeout(hostId==owner ? w : WindowFromPoint(p), 0x84, IntPtr.Zero, new IntPtr((p.Y << 16) | (p.X & 65535)),
                2, 2000, out hit) == IntPtr.Zero) throw new Exception("WM_NCHITTEST timed out");
        Console.WriteLine("WM_NCHITTEST = " + hit);
        if (hit.ToInt32() != 1) throw new Exception("Button is not HTCLIENT, got " + hit);
        Point original, here;
        if (!GetCursorPos(out original) || !SetCursorPos(p.X,p.Y)) throw new Exception("Cannot move test cursor");
        try {
            System.Threading.Thread.Sleep(450);
            if (!GetCursorPos(out here) || here.X != p.X || here.Y != p.Y) throw new Exception("Cursor moved");
            CheckTarget(w, owner, here);
            if (GetForegroundWindow()!=w) {
                // SDL obtains coordinates from the pointer. Never send global
                // mouse input if the test is not the active foreground window.
                IntPtr target=WindowFromPoint(here);
                var point=new IntPtr((y<<16)|(x&65535));
                PostMessage(target,0x200,IntPtr.Zero,point);
                System.Threading.Thread.Sleep(120);
                CheckTarget(w, owner, p);
                if (WindowFromPoint(p)!=target) throw new Exception("Test child changed");
                PostMessage(target,0x201,new IntPtr(1),point);
                PostMessage(target,0x202,IntPtr.Zero,point);
                System.Threading.Thread.Sleep(235);
                Console.WriteLine("Targeted click in test window");
                return;
            }
            if (GetForegroundWindow()!=w) throw new Exception("Test lost focus");
            mouse_event(6, 0, 0, 0, UIntPtr.Zero);
            System.Threading.Thread.Sleep(215);
        } finally {
            if (GetCursorPos(out here) && here.X == p.X && here.Y == p.Y) SetCursorPos(original.X,original.Y);
        }
    }
}
"@
[TitlebarClick]::Click([IntPtr]$HostHandle, $OwnerId, $X, $Y, $HostId)
