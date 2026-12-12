using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class X11WindowCapture
{
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint flags);

    [DllImport("user32.dll")]
    private static extern bool GetClientRect(IntPtr hwnd, out RECT rect);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")]
    private static extern int SetWindowLong(IntPtr hwnd, int index, int value);
    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder title, int maxCount);
    private delegate bool EnumWindowsCallback(IntPtr hwnd, IntPtr context);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr context);

    private sealed class DisplayWindow
    {
        public IntPtr Handle;
        public string Title;
        public int Width;
        public int Height;
    }

    public static int Main(string[] args)
    {
        try
        {
            if (args.Length == 1)
            {
                if (args[0] == "--discover") return Discover();
                if (args[0] == "--place-offscreen" || args[0] == "--place-visible")
                {
                    Place(FindDisplayWindow(), args[0] == "--place-visible");
                    return 0;
                }
            }

            long hwnd = 0;
            int width = 0;
            int height = 0;
            int fps = 15;

            for (var i = 0; i < args.Length - 1; i++)
            {
                switch (args[i])
                {
                    case "--hwnd": hwnd = long.Parse(args[++i]); break;
                    case "--width": width = int.Parse(args[++i]); break;
                    case "--height": height = int.Parse(args[++i]); break;
                    case "--fps": fps = int.Parse(args[++i]); break;
                }
            }

            if (hwnd == 0 || width <= 0 || height <= 0)
            {
                Console.Error.WriteLine("usage: capture.exe --discover | --place-offscreen | --place-visible | --hwnd N --width W --height H [--fps N]");
                return 2;
            }

            Run(new IntPtr(hwnd), width, height, fps);
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.Message);
            return 1;
        }
    }

    private static int Discover()
    {
        var window = FindDisplayWindow();
        var title = window.Title.Replace("\\", "\\\\").Replace("\"", "\\\"");
        Console.WriteLine(
            "{\"hwnd\":" + window.Handle.ToInt64() +
            ",\"width\":" + window.Width +
            ",\"height\":" + window.Height +
            ",\"title\":\"" + title + "\"}");
        return 0;
    }

    private static DisplayWindow FindDisplayWindow()
    {
        uint managedPid;
        uint.TryParse(Environment.GetEnvironmentVariable("WIN32_XSERVER_PID"), out managedPid);
        var processIds = new HashSet<uint>();
        foreach (var proc in Process.GetProcessesByName("vcxsrv"))
        {
            using (proc)
            {
                var pid = (uint)proc.Id;
                if (managedPid == 0 || managedPid == pid) processIds.Add(pid);
            }
        }

        DisplayWindow best = null;
        IntPtr minimized = IntPtr.Zero;
        EnumWindows(delegate(IntPtr hwnd, IntPtr context) {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (!processIds.Contains(pid)) return true;

            var title = new StringBuilder(256);
            GetWindowText(hwnd, title, title.Capacity);
            if (!title.ToString().StartsWith("VcXsrv Server", StringComparison.OrdinalIgnoreCase)) return true;
            if (IsIconic(hwnd))
            {
                minimized = hwnd;
                return true;
            }

            RECT rect;
            if (!GetClientRect(hwnd, out rect) || rect.Right <= 0 || rect.Bottom <= 0) return true;
            if (best == null || (long)rect.Right * rect.Bottom > (long)best.Width * best.Height)
            {
                best = new DisplayWindow { Handle = hwnd, Title = title.ToString(), Width = rect.Right, Height = rect.Bottom };
            }
            return true;
        }, IntPtr.Zero);

        if (best != null) return best;
        if (minimized != IntPtr.Zero)
        {
            ShowWindowAsync(minimized, 4); // SW_SHOWNOACTIVATE
            throw new InvalidOperationException("Restoring the minimized VcXsrv display window");
        }
        throw new InvalidOperationException("No VcXsrv display window with a usable client area was found");
    }

    private static void Place(DisplayWindow window, bool visible)
    {
        if (!visible)
        {
            // Apply the tool-window style while hidden so Explorer forgets the taskbar button.
            const int GWL_EXSTYLE = -20, WS_EX_TOOLWINDOW = 0x80, WS_EX_APPWINDOW = 0x40000;
            ShowWindow(window.Handle, 0);
            int style = GetWindowLong(window.Handle, GWL_EXSTYLE);
            SetWindowLong(window.Handle, GWL_EXSTYLE, (style | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW);
        }
        var x = visible ? 100 : GetSystemMetrics(76) - window.Width - 100;
        var y = visible ? 100 : GetSystemMetrics(77);
        // SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW
        if (!SetWindowPos(window.Handle, IntPtr.Zero, x, y, 0, 0, 0x0075))
        {
            throw new InvalidOperationException("Could not position the VcXsrv display window");
        }
    }

    private static void Run(IntPtr hwnd, int width, int height, int fps)
    {
        var frame = new byte[width * height * 4];
        var output = Console.OpenStandardOutput();
        var rect = new Rectangle(0, 0, width, height);
        var delay = Math.Max(1, 1000 / Math.Max(1, fps));
        var clock = Stopwatch.StartNew();
        long nextFrame = clock.ElapsedMilliseconds;

        using (var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb))
        using (var graphics = Graphics.FromImage(bitmap))
        {
            while (IsWindow(hwnd))
            {
                if (IsIconic(hwnd) || !IsWindowVisible(hwnd))
                {
                    ShowWindowAsync(hwnd, 4); // SW_SHOWNOACTIVATE
                    Thread.Sleep(200);
                }
                RECT clientRect;
                if (!GetClientRect(hwnd, out clientRect) || clientRect.Right != width || clientRect.Bottom != height)
                {
                    throw new InvalidOperationException("VcXsrv display size changed; capture will reconnect");
                }
                var hdc = graphics.GetHdc();
                try
                {
                    // PW_CLIENTONLY | PW_RENDERFULLCONTENT: use the window's own
                    // paint path so overlapping windows do not leak into the stream.
                    PrintWindow(hwnd, hdc, 3);
                }
                finally
                {
                    graphics.ReleaseHdc(hdc);
                }

                var data = bitmap.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                try
                {
                    var rowBytes = width * 4;
                    for (var y = 0; y < height; y++)
                    {
                        Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), frame, y * rowBytes, rowBytes);
                    }
                }
                finally
                {
                    bitmap.UnlockBits(data);
                }

                try
                {
                    output.Write(frame, 0, frame.Length);
                    output.Flush();
                }
                catch (IOException)
                {
                    return;
                }
                catch (ObjectDisposedException)
                {
                    return;
                }

                nextFrame += delay;
                var now = clock.ElapsedMilliseconds;
                if (nextFrame > now)
                {
                    Thread.Sleep((int)(nextFrame - now));
                }
                else
                {
                    nextFrame = now;
                }
            }
        }
    }
}
