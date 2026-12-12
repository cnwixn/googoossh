#!/bin/sh
set -eu

mkdir -p /data /run/sshd

generate() {
  type="$1"
  shift
  key="/data/ssh_host_${type}_key"
  if [ ! -f "$key" ]; then
    ssh-keygen -q -t "$type" "$@" -N '' -f "$key"
  fi
  chmod 600 "$key"
  chmod 644 "$key.pub"
}

generate rsa -b 3072
generate ecdsa -b 256
generate ed25519

# Host keys live in a volume, so known_hosts survives container rebuilds.
exec /usr/sbin/sshd -D -e \
  -o PasswordAuthentication=yes \
  -o KbdInteractiveAuthentication=yes \
  -o X11Forwarding=yes \
  -o X11UseLocalhost=yes \
  -o AllowTcpForwarding=yes \
  -o HostKey=/data/ssh_host_rsa_key \
  -o HostKey=/data/ssh_host_ecdsa_key \
  -o HostKey=/data/ssh_host_ed25519_key
