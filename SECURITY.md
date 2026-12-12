# Security and local data

googoossh is a single-user local application. Keep the web console on loopback. Anyone with access to the web service can start SSH sessions, interact with the shared browser display or shut down this instance. The console has no independent authentication or TLS.

## Network boundaries

- The Windows launcher uses 127.0.0.1. The optional Docker Compose setup publishes its ports on loopback as well.
- VcXsrv uses TCP ports in the range 6000–6099 and may listen on all interfaces. X access control stays enabled. No public inbound firewall exception is required. The launcher does not change firewall policy.
- Each Windows desktop tab has a separate X server. Desktop clipboard integration gives X applications access to clipboard contents. Browser popup sessions share one screen and can send input through XTEST. Only use trusted hosts together.
- OpenSSH requests untrusted X11 forwarding by default. The optional trusted forwarding setting grants more access to X11 clients. Enable it only for hosts you trust.

## Credentials and host keys

- Recent logins are available in local loopback mode. The Windows launcher stores the host and username as plain text under `%LOCALAPPDATA%\googoossh\recent-logins`. Anyone with access to this local console or directory can read them. Login history excludes passwords, keys, verification codes and terminal output.
- When remembering a login, OpenSSH uses a fixed `LocalCommand` to write an authentication marker in its temporary session directory. This takes precedence over a custom local command for that connection. Uncheck the option to leave your SSH configuration in control. Plink uses its post-authentication prompt.
- OpenSSH accepts interactive passwords in the terminal. The app writes pasted keys and Plink passwords to temporary files under the current user's temporary directory. On Windows it restricts the folder to the current account before writing credentials.
- Normal session closure removes these files. A crash can leave temporary files behind. Startup checks for old googoossh session folders whose owning process is gone.
- OpenSSH uses accept-new for previously unseen hosts and rejects changed keys. Verify host fingerprints independently. The Windows host key file is `%LOCALAPPDATA%\googoossh\known_hosts`. Plink uses its own Windows registry cache.
- Do not share private keys, connection logs, real terminal screenshots or the contents of your local state directory in issues or commits.
