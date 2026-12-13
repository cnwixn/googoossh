# Windows components

Double-click **Start Windows.cmd** to start the Windows x64 app. The launcher verifies the archives before first extraction and caches them under `%LOCALAPPDATA%\googoossh\runtime`. All links below are for reference. Startup uses local files.

| File | SHA-256 |
| --- | --- |
| `vcxsrv-21.1.16.1-win-x64.zip` | `127231017d6dc1199b654f732d36d72b8f537fed05ead47cd91677cf566ffe43` |
| `plink-0.85-x64.exe` | `969f36879d5716aa1a9811f43a6a6510e8f08372dbeb9695b810b9c776f39c75` |
| `WindowsJob.dll` | `6285c5f600070e465de93ff80981218682f5be2cdc9cc334d445786ca652b9d0` |

The launcher uses [WindowsJob.cs](../../win/WindowsJob.cs) to group each instance's processes into a Windows job. To rebuild from the project root with the .NET Framework compiler, run `csc.exe /nologo /target:library /optimize+ /out:vendor\windows\WindowsJob.dll win\WindowsJob.cs` and update the hash here and in `scripts/start-windows.ps1`.

The portable VcXsrv bundle was extracted from the [official 21.1.16.1 release](https://github.com/marchaesen/vcxsrv/releases/tag/21.1.16.1). The input installer SHA-256 was `dea6c7d67d3d15b4ed45c87b63a83c88f4aceaaef5425630f0e97a0bad70d620`. The bundle retains the server, runtime libraries, fonts, XKB files and X11 helpers. It omits the installer, XLaunch, the duplicate Plink binary and sample applications. [Upstream source and licenses](https://github.com/marchaesen/vcxsrv/tree/21.1.16.1)

Plink is part of PuTTY. [Bundled licence](PuTTY-LICENCE.txt) · [Official downloads](https://www.chiark.greenend.org.uk/~sgtatham/putty/releases/0.85.html) · [SHA-256 checksums](https://the.earth.li/~sgtatham/putty/0.85/sha256sums)

- `ssh-x11-runtime-win-x64.zip` contains Node.js 24.17.0, the production packages from the project's lockfile, the Windows OpenSSH 9.5p1 client, and the project's Win32 capture helper. Package licences are included in the archive. [Node.js source](https://github.com/nodejs/node/tree/v24.17.0) · [OpenSSH for Windows source](https://github.com/PowerShell/openssh-portable) · [Capture source](../../win/capture.cs)
- `ffmpeg-8.1.1-win-x64.zip` contains the FFmpeg 8.1.1 x64 executable from Gyan's full build and its GPL licence and build notes. [FFmpeg source](https://ffmpeg.org/releases/ffmpeg-8.1.1.tar.xz) · [Windows build information](https://www.gyan.dev/ffmpeg/builds/)
- [`runtime.json`](runtime.json) records the three archive hashes and required files.
- The browser also loads a local copy of @xterm/addon-unicode11 0.9.0. [MIT license](../../public/vendor/unicode11/LICENSE)
