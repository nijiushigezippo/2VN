# Inspect only an isolated InkScene test book. The Electron screenshot API cannot see SDL.
param([long]$HostHandle, [int]$ReaderId, [string]$OutputDir)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
public static class TurnProbe {
    public struct Rect {public int Left, Top, Right, Bottom;}
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point pt);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr w);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr w,out int pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w,out Rect r);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point pt);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr w,uint msg,IntPtr a,IntPtr b);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr w,int index);

    static void Check(IntPtr target, IntPtr host, int pid, Rect r, int step) {
        int actual;
        GetWindowThreadProcessId(target,out actual);
        if(pid!=actual || GetParent(target)!=host) throw new Exception("Not the test reader");
        for(int y=r.Top+10;y<r.Bottom;y+=step)
            for(int x=r.Left+10;x<r.Right;x+=step)
                if(WindowFromPoint(new Point(x,y))!=target) throw new Exception("Test window covered");
    }

    public static string Test(IntPtr host,int pid,string folder) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        Rect b,r;
        if(!GetWindowRect(host,out b)) throw new Exception("No host");
        IntPtr child=WindowFromPoint(new Point((b.Left+b.Right)/2,(b.Top+b.Bottom)/2));
        if(!GetWindowRect(child,out r)) throw new Exception("No child");
        int w=r.Right-r.Left,h=r.Bottom-r.Top;
        if(w<760 || h<540) throw new Exception("Reader too small");
        Check(child,host,pid,r,32);
        Point old,pt=new Point(r.Left+w*2/3,r.Top+h/2);
        if(!GetCursorPos(out old) || !SetCursorPos(pt.X,pt.Y)) throw new Exception("No test pointer");
        // On the multicolored fixed fixture, count flat near-black 9x9 squares
        // on a 4px grid. Track the exact loading backdrop (#09100f) separately.
        int bad=0,max=0,n=0,clicks=0,largest=0,previous=-1;
        var buf = new int[w*h];
        var watch=Stopwatch.StartNew();
        long next=1000;
        try {
            using(var screen=new Bitmap(w,h,PixelFormat.Format32bppRgb))
            using(var g=Graphics.FromImage(screen)){
                while(watch.ElapsedMilliseconds<10500) {
                    Check(child,host,pid,r,240);
                    long now=watch.ElapsedMilliseconds;
                    if(now>=next && clicks<24) {
                        Point current;
                        if(WindowFromPoint(pt)!=child || !GetCursorPos(out current) || current!=pt)
                            throw new Exception("Test pointer moved or reader lost focus");
                        IntPtr mouse=new IntPtr((h/2<<16)|(w*2/3));
                        PostMessage(child,0x201,new IntPtr(1),mouse);
                        PostMessage(child,0x202,IntPtr.Zero,mouse);
                        next=now+(clicks<8?650:210); clicks++;
                    }
                    g.CopyFromScreen(r.Left,r.Top,0,0,screen.Size);
                    var data=screen.LockBits(new Rectangle(0,0,w,h),ImageLockMode.ReadOnly,PixelFormat.Format32bppRgb);
                    Marshal.Copy(data.Scan0,buf,0,buf.Length);
                    screen.UnlockBits(data);
                    int spots=0,hostPixels=0;
                    for(int y=6;y<h-12;y+=4)
                        for(int x=6;x<w-12;x+=4) {
                            int k=y*w+x,c=buf[k]&0xffffff;
                            if(c==0x09100f)hostPixels++;
                            if((c&0xe0e0e0)==0 && (buf[k+8]&0xffffff)==c &&
                              (buf[k+8*w]&0xffffff)==c && (buf[k+8*w+8]&0xffffff)==c && (buf[k+4*w+4]&0xffffff)==c)
                                spots++;
                        }
                    if(spots>8) {
                        bad++;
                        if(previous!=clicks) Console.WriteLine("dark after #"+clicks+" t="+now+" stage="+hostPixels);
                        previous=clicks;
                    }
                    if(spots>max) {
                        if(spots>8 && (max<=8 || spots>max*2)){
                            Check(child,host,pid,r,32);
                            screen.Save(Path.Combine(folder,"darkest.png"),ImageFormat.Png);
                            Console.WriteLine("t="+now+" clicks="+clicks+" patches="+spots+" stage="+hostPixels);
                        }
                        max=spots;
                    }
                    largest=Math.Max(largest,hostPixels);
                    n++;
                }
            }
        } finally {
            Point here;
            if(GetCursorPos(out here) && here==pt)SetCursorPos(old.X,old.Y);
        }
        return String.Format("host={0:x} child={1:x} frames={2} clicks={3} max={4} hostMax={5} bad={6}",GetWindowLong(host,-16),GetWindowLong(child,-16),n,clicks,max,largest,bad);
    }
}
"@ -ReferencedAssemblies System.Drawing
[TurnProbe]::Test([IntPtr]$HostHandle,$ReaderId,$OutputDir)
