#!/bin/sh
# Publish this host on the LAN as "magentiqa.local" over mDNS, so users reach
# MagentiQA by name instead of an IP and port.
#
#   sudo sh scripts/setup-dns.sh            # publish as magentiqa.local
#   sudo NAME=qa sh scripts/setup-dns.sh    # publish as qa.local instead
#
# How it works: avahi-daemon already answers mDNS queries for this machine; this
# only overrides the *published* name (the [server] host-name option). The system
# hostname is untouched, and the advertised address keeps tracking whatever IP the
# active interface has - important on a DHCP laptop that moves between Ethernet
# and Wi-Fi.
#
# Clients need no configuration: Windows 10+, macOS and Linux resolve ".local"
# names natively. The script is idempotent - re-running it is safe.

set -e

NAME="${NAME:-magentiqa}"
CONF=/etc/avahi/avahi-daemon.conf

[ "$(id -u)" = 0 ] || { echo "Run with sudo: sudo sh scripts/setup-dns.sh" >&2; exit 1; }
[ -f "$CONF" ] || { echo "$CONF not found - is avahi-daemon installed?" >&2; exit 1; }

# Reject anything that isn't a plain DNS label; it goes straight into the config.
case "$NAME" in
  *[!A-Za-z0-9-]*|-*|*-|'') echo "Invalid NAME '$NAME' - letters, digits and dashes only." >&2; exit 1;;
esac

if grep -qE '^\s*host-name=' "$CONF"; then
  sed -i "s/^\s*host-name=.*/host-name=$NAME/" "$CONF"        # already set - retarget it
elif grep -qE '^\s*#\s*host-name=' "$CONF"; then
  sed -i "0,/^\s*#\s*host-name=.*/s//host-name=$NAME/" "$CONF" # uncomment the stock line
else
  sed -i "0,/^\[server\]/s//[server]\nhost-name=$NAME/" "$CONF"
fi

systemctl restart avahi-daemon

echo "Published as $NAME.local - open http://$NAME.local from any PC on this network."
echo "If the host firewall is enabled, allow HTTP and mDNS:"
echo "  ufw allow 80/tcp && ufw allow 5353/udp"
