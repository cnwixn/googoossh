#!/bin/sh
# OpenSSH askpass helper. The password is passed via the environment, never argv.
printf '%s\n' "${SSH_PASSWORD:-}"
