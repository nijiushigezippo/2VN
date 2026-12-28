# Verify the actual desktop composite. Electron page screenshots exclude native child windows.
param([long]$HostHandle, [int]$ReaderId, [string]$Snapshot)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Drawing;
using System.Runtime.InteropServices;
public class ReaderProbe {
    public struct Rect { public int Left, Top, Right, Bottom; }
    public delegate bool Callback(IntPtr w, IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr w, Callback f, IntPtr p);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect rect);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr w);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr w);
    [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr w);
    [DllImport("user32.dll")] static extern int GetClassName(IntPtr w, System.Text.StringBuilder name, int max);
    static string Describe(IntPtr w) {
        Rect r;
        GetWindowRect(w,out r);
        var name=new System.Text.StringBuilder(128);
        GetClassName(w,name,128);
        return name.ToString() + " " + w + " at " + r.Left + "," + r.Top + " enabled=" + IsWindowEnabled(w);
    }
    public static int CountBrightPixels(IntPtr parent, int reader, string snapshot) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (parent == IntPtr.Zero) throw new Exception("Missing test window");
        IntPtr child = IntPtr.Zero;
        EnumChildWindows(parent, (w, p) => {
            int pid;
            GetWindowThreadProcessId(w, out pid);
            if (pid == reader && GetParent(w) == parent && IsWindowVisible(w)) child = w;
            return true;
        }, IntPtr.Zero);
        // PowerShell startup can take focus after Electron has focused its test window.
        if (child != IntPtr.Zero && GetForegroundWindow() != parent) {
            SetForegroundWindow(parent);
            System.Threading.Thread.Sleep(400);
        }

        Rect r;
        if (child == IntPtr.Zero || !GetWindowRect(child, out r))
            throw new Exception("Missing visible reader window");
        int width = r.Right - r.Left, height = r.Bottom - r.Top;
        Point center=new Point(r.Left+width/2,r.Top+height/2);
        for(int attempt=0;attempt<15 && WindowFromPoint(center)!=child;attempt++)
            System.Threading.Thread.Sleep(100);
        if (width < 400 || height < 300 ||
            WindowFromPoint(new Point(r.Left + width/2, r.Top + height/2)) != child)
            throw new Exception("Probe: parent " + Describe(parent) + ", child " + Describe(child) + ", top " + Describe(GetTopWindow(parent)) + ", target " + Describe(WindowFromPoint(center)) + ". Obstructed or small reader, size " + width + "x" + height + " host child " + (GetParent(WindowFromPoint(center))==parent) + " active " + (GetForegroundWindow()==parent));
        // A topmost test window may be inactive. Verify the actual displayed
        // surface across its entire area even if no screenshot is being saved.
        for(int i=8;i<width;i+=32)
            for(int j=8;j<height;j+=32)
                if(WindowFromPoint(new Point(r.Left+i,r.Top+j))!=child)
                    throw new Exception("Obstructed test window");
        // Only the isolated reader test may opt in to a local screenshot.
        int count = 0;
        using (var image = new Bitmap(width, height)) {
            using (var graphics = Graphics.FromImage(image))
                graphics.CopyFromScreen(r.Left, r.Top, 0, 0, image.Size);
            if(!String.IsNullOrEmpty(snapshot)){
                for(int i=8;i<width;i+=32)
                    for(int j=8;j<height;j+=32)
                        if(WindowFromPoint(new Point(r.Left+i,r.Top+j))!=child)
                            throw new Exception("Obstructed test window");
                image.Save(snapshot,System.Drawing.Imaging.ImageFormat.Png);
            }
            for (int x = width/10; x < width*9/10; x += 2)
                for (int y = height/5; y < height*4/5; y += 2) {
                    Color c = image.GetPixel(x,y);
                    if (c.R > 145 && c.G > 145 && c.B > 145) count++;
                }
        }
        return count;
    }
}
"@ -ReferencedAssemblies System.Drawing
[ReaderProbe]::CountBrightPixels([IntPtr]$HostHandle, $ReaderId, $Snapshot)
