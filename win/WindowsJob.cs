using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// Owned only by the launcher. Windows closes its handle even on forced exit.
public sealed class WindowsJob : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public long PerProcessTime, PerJobTime;
        public uint LimitFlags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref ExtendedLimits limits, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);

    private readonly SafeFileHandle job = CreateJobObject(IntPtr.Zero, null);

    public WindowsJob()
    {
        const uint KillOnJobClose = 0x2000;
        const int JobObjectExtendedLimitInformation = 9;
        var limits = new ExtendedLimits { LimitFlags = KillOnJobClose };
        if (job.IsInvalid || !SetInformationJobObject(job, JobObjectExtendedLimitInformation,
            ref limits, Marshal.SizeOf(limits)))
            throw new Win32Exception();
    }

    public Process Start(string file, string arguments, string directory, bool hidden)
    {
        var info = new ProcessStartInfo(file, arguments) {
            WorkingDirectory = directory, UseShellExecute = false,
            WindowStyle = hidden ? ProcessWindowStyle.Hidden : ProcessWindowStyle.Normal
        };
        var child = Process.Start(info);
        try
        {
            if (!AssignProcessToJobObject(job, child.Handle) && !child.HasExited)
                throw new Win32Exception();
            return child;
        }
        catch
        {
            if (!child.HasExited) child.Kill();
            child.Dispose();
            throw;
        }
    }

    public void Dispose() { job.Dispose(); }
}
