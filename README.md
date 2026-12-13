# googoossh

Run an SSH terminal in your browser and open remote Linux applications in their own Windows desktop windows. You can also view and control the remote display in a separate browser popup.

**Windows x64 · Standard user account · Offline setup · No separate X server installation**

![Connection screen with Windows desktop and OpenSSH selected](docs/connect.png)

## Start on Windows

1. Select **Code → Download ZIP** on GitHub. Choose **Extract All** and keep the entire folder together. If you already have a copy, you can use it offline.
2. Double-click **[Start Windows.cmd](Start%20Windows.cmd)**. Leave the launcher running. On first use it verifies and unpacks the bundled programs into `%LOCALAPPDATA%\googoossh`. This may take a minute.
3. Your browser opens the local console. If the page does not appear, open the **Open** address printed by the launcher. It normally uses <http://127.0.0.1:3000>, with ports 3001–3010 as alternatives.
4. Enter your host, port and username. Keep **Windows desktop** and **OpenSSH** selected for your first connection. Click **Connect**.
5. Enter your password and any second factor when the terminal asks. Password characters stay hidden. For a private key, use **Advanced** before connecting.

You need Windows x64 with Windows PowerShell 5.1, the .NET Framework and a modern browser such as Edge or Chrome. The Windows launcher uses the [bundled runtime](vendor/windows/README.md) for Node.js, terminal libraries, SSH, VcXsrv, video capture and FFmpeg. It creates no desktop shortcut and needs no npm, Docker, WSL or administrator rights. Your computer still needs network access to the SSH host and permission to run local executables.

> The web console listens on your PC. You can decline a Windows Firewall request for public inbound access. SSH carries the X11 traffic from the remote host. Keep X11 ports closed to other computers.

## Choose where apps appear

Choose the display **before connecting**. Open another session to switch modes while keeping the first session alive.

| GUI display | What happens when you start a graphical application |
| --- | --- |
| **Windows desktop** | Each application opens on the PC running googoossh. Move, resize, click and type in the window as usual. Each tab has a separate X server. |
| **WebGPU popup** | Click **X11 ↗** to open the shared display. Click inside the app to type. Use **Release keyboard** to return control to the browser. Closing the popup leaves your SSH session running. |

The popup renders decoded video with WebGPU when available. A video fallback works without WebGPU. This setting affects the local display only. GPU computation and rendering on the remote machine depend on that machine.

### Try a graphical application

After login, check that SSH supplied a display.

```sh
echo "$DISPLAY"
```

A value such as `localhost:10.0` means the session has an X11 display. Leave that value in place. If your host has `xclock`, run `xclock &` as a quick check.

For RELION, follow your cluster's instructions to start an interactive session, load the software and enter your project directory. Once RELION is available, run `relion &`. If your workflow opens a second shell on a compute node, check `$DISPLAY` again there. That shell also needs X11 forwarding.

### Use OpenCode and other terminal apps

Select **OpenSSH** and run `opencode` in the terminal after login. OpenSSH follows browser resizing. The terminal supports Unicode character widths and suppresses color queries that can put stray `rgb:` text into Windows terminal input. **Plink** is available for compatibility and may report a fixed terminal size.

## Reuse a recent login

Leave **Remember host and username on this PC** checked to save a successful
login. In **New session**, expand **Recent logins** and select a username and
host to fill both fields. Check the port and click **Connect**. The list is
shared across browsers and local launcher ports for the same Windows account.

Use **Delete** beside an entry or **Clear all** to remove the list. Open
sessions and trusted SSH host keys stay in place. Uncheck the box before
connecting to skip saving that login. Earlier sessions cannot be recovered
from SSH host keys.

## Manage sessions

- **New session** opens a new tab. Select a tab to return to its connection and scrollback.
- **Close session** disconnects the selected tab and closes its desktop GUI windows. Save work first.
- **Quit** stops all sessions and the local server for this launcher. Closing its launcher window also stops its bundled X servers. Closing the browser alone can leave the launcher running.
- To remove the app, quit it and delete the extracted folder. The cache in `%LOCALAPPDATA%\googoossh\runtime` can be rebuilt from the bundle. Keep `known_hosts` if you want to retain previously recorded SSH host identities.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Startup reports a missing archive or hash mismatch | Extract a fresh complete copy. Make sure all files in `vendor\windows` are available locally, including files synced by a cloud drive. |
| The launcher is blocked on a managed PC | Check whether your organization permits PowerShell and local executables. The launcher cannot override application control policies. |
| SSH connects but no GUI appears | Check the chosen display mode and `echo "$DISPLAY"`. The remote SSH server needs X11 forwarding and `xauth`. A blank display must be resolved on the SSH connection or the remote host. |
| A popup is blocked or blank | Allow popups for the local address. Start a graphical app in a **WebGPU popup** session and click **Reconnect**. Desktop sessions have their own displays. |
| A TUI looks scrambled | Reconnect using **OpenSSH**. Check `locale charmap` for UTF-8 and `stty size` for changes when resizing the browser. |
| Text input in a popup does not work | Click the text field first. Pasted text and input-method commits require the remote app to support Ctrl+V. |

## Privacy and trust

Use googoossh on a trusted PC. The web console has no separate login. Popup sessions share a screen and keyboard input. Desktop mode integrates with the Windows clipboard. Review [local storage, SSH host keys and X11 trust](SECURITY.md) before handling sensitive data.

Project code is distributed under the [MIT License](LICENSE). Bundled programs retain their [upstream licenses](vendor/windows/README.md).
